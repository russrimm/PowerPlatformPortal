import 'server-only'

import { hkdfSync, randomUUID } from 'node:crypto'

import { EncryptJWT, errors, jwtDecrypt } from 'jose'

import { getRedisClient, isRedisEnabledForRuntime } from '@/lib/redis/client'

/**
 * Server-issued approval for state-changing assistant tool calls.
 *
 * The model can only *propose* a write. The proposal is sealed into an opaque,
 * encrypted token that binds the exact tool, the exact (server-validated)
 * arguments and the signed-in caller. The token is returned to the browser as
 * part of an approval card and is never shown to the model, so tenant text that
 * the model read cannot approve its own action. Only a separate, CSRF-protected
 * request from the user's browser can redeem it.
 */

const CONTEXT = 'portal360-chat-action-confirmation'
const SALT = 'portal360-chat-action-confirmation-salt'
const AUDIENCE = 'portal360-chat-action'
const MAX_TOKEN_LENGTH = 8_000
const MAX_ARGS_JSON_LENGTH = 4_000
const MAX_CLAIMED_IDS = 5_000

export const CHAT_ACTION_CONFIRMATION_TTL_SECONDS = 300

export type ChatActionConfirmationErrorCode =
  | 'invalid'
  | 'expired'
  | 'actor_mismatch'
  | 'already_used'
  | 'too_large'
  | 'unavailable'

export class ChatActionConfirmationError extends Error {
  constructor(
    message: string,
    readonly code: ChatActionConfirmationErrorCode,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ChatActionConfirmationError'
  }
}

export interface ChatActionConfirmation {
  jti: string
  tool: string
  args: Record<string, unknown>
  /** Epoch milliseconds. */
  expiresAt: number
}

function normalizeActor(actor: string | null | undefined): string {
  const normalized = actor?.trim().toLowerCase() ?? ''
  if (!normalized || normalized === 'unknown') {
    throw new ChatActionConfirmationError(
      'The signed-in account could not be identified, so this action cannot be approved.',
      'unavailable',
      403,
    )
  }
  return normalized
}

function deriveKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET
  if (!secret) {
    throw new ChatActionConfirmationError(
      'Action approval is unavailable because AUTH_SECRET/NEXTAUTH_SECRET is not configured.',
      'unavailable',
      500,
    )
  }
  const derived = hkdfSync(
    'sha256',
    Buffer.from(secret, 'utf8'),
    Buffer.from(SALT, 'utf8'),
    Buffer.from(CONTEXT, 'utf8'),
    32,
  )
  return derived instanceof Uint8Array ? derived : new Uint8Array(derived)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function createChatActionConfirmation(input: {
  actor: string | null | undefined
  tool: string
  args: Record<string, unknown>
}): Promise<{ token: string; expiresAt: string }> {
  const actor = normalizeActor(input.actor)
  if (JSON.stringify(input.args).length > MAX_ARGS_JSON_LENGTH) {
    throw new ChatActionConfirmationError(
      'This action is too large to review in the approval card. Split it into smaller changes.',
      'too_large',
      413,
    )
  }

  const expiresAtSeconds = Math.floor(Date.now() / 1000) + CHAT_ACTION_CONFIRMATION_TTL_SECONDS
  const token = await new EncryptJWT({ v: 1, actor, tool: input.tool, args: input.args })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(AUDIENCE)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(expiresAtSeconds)
    .encrypt(deriveKey())

  return { token, expiresAt: new Date(expiresAtSeconds * 1000).toISOString() }
}

export async function openChatActionConfirmation(
  token: string,
  actor: string | null | undefined,
): Promise<ChatActionConfirmation> {
  const expectedActor = normalizeActor(actor)
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    throw new ChatActionConfirmationError('Invalid approval token.', 'invalid', 400)
  }

  try {
    const { payload } = await jwtDecrypt(token, deriveKey(), { audience: AUDIENCE })
    if (
      payload.v !== 1 ||
      typeof payload.actor !== 'string' ||
      typeof payload.tool !== 'string' ||
      !isRecord(payload.args) ||
      typeof payload.jti !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      throw new ChatActionConfirmationError('Invalid approval token.', 'invalid', 400)
    }
    if (payload.actor !== expectedActor) {
      throw new ChatActionConfirmationError(
        'This approval was issued to a different account.',
        'actor_mismatch',
        403,
      )
    }
    return {
      jti: payload.jti,
      tool: payload.tool,
      args: payload.args,
      expiresAt: payload.exp * 1000,
    }
  } catch (error) {
    if (error instanceof ChatActionConfirmationError) throw error
    if (error instanceof errors.JWTExpired) {
      throw new ChatActionConfirmationError(
        'This approval has expired. Ask the assistant to propose the action again.',
        'expired',
        410,
      )
    }
    throw new ChatActionConfirmationError('Invalid approval token.', 'invalid', 400)
  }
}

declare global {
  var __chatActionConfirmationClaimed: Map<string, number> | undefined
}

// Keeps the claim alive slightly past token expiry so clock skew between
// instances cannot reopen a redeemed token.
const CLAIM_TTL_GRACE_SECONDS = 60

/**
 * Marks a token as redeemed so a retry or double click cannot repeat the write.
 *
 * When Redis is configured the claim is a single atomic `SET NX EX`, so it holds
 * across every instance. If Redis is configured but unreachable the claim is
 * refused (HTTP 503, `unavailable`) rather than falling back to a per-process
 * record that another instance could not see. Without Redis (local development
 * or a single instance) the claim is per process only.
 */
export async function claimChatActionConfirmation(jti: string, expiresAt: number): Promise<boolean> {
  if (isRedisEnabledForRuntime()) {
    const redis = await getRedisClient()
    if (!redis) throw claimUnavailableError()
    const ttlSeconds = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)) + CLAIM_TTL_GRACE_SECONDS
    try {
      const result = await redis.set(`chat-action-claim:${jti}`, '1', { NX: true, EX: ttlSeconds })
      return result === 'OK'
    } catch {
      throw claimUnavailableError()
    }
  }

  return claimInMemory(jti, expiresAt)
}

function claimUnavailableError(): ChatActionConfirmationError {
  return new ChatActionConfirmationError(
    'Approvals are temporarily unavailable because the shared approval store could not be reached. Try again shortly.',
    'unavailable',
    503,
  )
}

function claimInMemory(jti: string, expiresAt: number): boolean {
  const claimed = (globalThis.__chatActionConfirmationClaimed ??= new Map<string, number>())
  const now = Date.now()
  for (const [id, expiry] of claimed) {
    if (expiry <= now) claimed.delete(id)
  }
  if (claimed.has(jti)) return false
  if (claimed.size >= MAX_CLAIMED_IDS) {
    const oldest = claimed.keys().next().value
    if (oldest !== undefined) claimed.delete(oldest)
  }
  claimed.set(jti, expiresAt)
  return true
}
