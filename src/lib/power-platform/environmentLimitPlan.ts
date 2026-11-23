import 'server-only'

import { createHash, hkdfSync, timingSafeEqual } from 'node:crypto'

import { errors, jwtVerify, SignJWT } from 'jose'

/**
 * Short-lived, signed preview plan for environment limit writes.
 *
 * A preview reports which environments would change. The token returned with it
 * binds the signed-in caller, the effective tenant, the exact change-target IDs
 * and the requested settings, so an apply can write only what the administrator
 * reviewed. The key is derived from the session secret; when it is absent the
 * plan can be neither issued nor redeemed.
 */

const CONTEXT = 'portal360-environment-limit-plan'
const SALT = 'portal360-environment-limit-plan-salt'
const AUDIENCE = 'portal360-environment-limit-plan'
const MAX_TOKEN_LENGTH = 2_000

export const ENVIRONMENT_LIMIT_PLAN_TTL_SECONDS = 15 * 60

export class EnvironmentLimitPlanError extends Error {
  /** Fixed, client-safe text. */
  readonly publicMessage: string

  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.publicMessage = message
    this.name = 'EnvironmentLimitPlanError'
  }
}

export interface EnvironmentLimitPlanInput {
  tenantId: string
  actor: string
  scope: 'selected' | 'all'
  /** The change targets: the environments a preview reported as `preview`. */
  environmentIds: readonly string[]
  limitCredits?: number
  payGoOverage: boolean
  tenantPool: boolean
  alert: boolean
}

const STALE_PLAN = 'The preview is no longer valid for this request. Preview again before applying.'

function deriveKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET
  if (!secret) {
    throw new EnvironmentLimitPlanError(
      'Applying limits is unavailable because the portal signing secret is not configured.',
      503
    )
  }
  const derived = hkdfSync(
    'sha256',
    Buffer.from(secret, 'utf8'),
    Buffer.from(SALT, 'utf8'),
    Buffer.from(CONTEXT, 'utf8'),
    32
  )
  return derived instanceof Uint8Array ? derived : new Uint8Array(derived)
}

/** Throws before any provider work when the plan cannot be signed or verified. */
export function requireEnvironmentLimitPlanKey(): void {
  deriveKey()
}

function digestOf(input: EnvironmentLimitPlanInput): string {
  const canonical = JSON.stringify({
    v: 1,
    tenantId: input.tenantId.toLowerCase(),
    actor: input.actor.trim().toLowerCase(),
    scope: input.scope,
    environmentIds: [...new Set(input.environmentIds)].sort(),
    limitCredits: input.limitCredits ?? null,
    payGoOverage: input.payGoOverage,
    tenantPool: input.tenantPool,
    alert: input.alert,
  })
  return createHash('sha256').update(canonical).digest('hex')
}

export async function issueEnvironmentLimitPlan(
  input: EnvironmentLimitPlanInput
): Promise<{ token: string; expiresAt: string }> {
  const key = deriveKey()
  const expiresAtSeconds = Math.floor(Date.now() / 1000) + ENVIRONMENT_LIMIT_PLAN_TTL_SECONDS
  const token = await new SignJWT({ v: 1, digest: digestOf(input) })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(expiresAtSeconds)
    .sign(key)
  return { token, expiresAt: new Date(expiresAtSeconds * 1000).toISOString() }
}

/** Rejects with 409 unless the token was issued for exactly this caller, tenant, targets and settings. */
export async function verifyEnvironmentLimitPlan(token: string, input: EnvironmentLimitPlanInput): Promise<void> {
  const key = deriveKey()
  if (!token || token.length > MAX_TOKEN_LENGTH) throw new EnvironmentLimitPlanError(STALE_PLAN, 409)

  let claimed: unknown
  try {
    const { payload } = await jwtVerify(token, key, { audience: AUDIENCE, algorithms: ['HS256'] })
    claimed = payload.v === 1 ? payload.digest : undefined
  } catch (error) {
    throw new EnvironmentLimitPlanError(
      error instanceof errors.JWTExpired
        ? 'The preview has expired. Preview again before applying.'
        : STALE_PLAN,
      409
    )
  }

  const expected = Buffer.from(digestOf(input), 'utf8')
  const actual = typeof claimed === 'string' ? Buffer.from(claimed, 'utf8') : Buffer.alloc(0)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new EnvironmentLimitPlanError(STALE_PLAN, 409)
  }
}
