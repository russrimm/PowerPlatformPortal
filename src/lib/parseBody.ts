/**
 * Defensive request body parsing helpers.
 *
 * Use these instead of bare `await request.json()` to get:
 *   - Body size limit (default 1 MiB) → blocks DoS via huge payloads
 *   - JSON parse with try/catch → clean 400 instead of 500 + stack trace
 *   - Prototype pollution guard → strips `__proto__` / `constructor` keys at top level
 *   - Optional Zod schema validation
 *
 * Routes that need richer per-field validation should declare a Zod schema
 * in `src/lib/schemas/` and pass it as the second argument; everything else
 * gets the baseline safety for free.
 *
 * @example
 *   import { parseJsonBody } from '@/lib/parseBody'
 *
 *   const { value, error } = await parseJsonBody(request, BodySchema)
 *   if (error) return error
 *   // value is now typed as z.infer<typeof BodySchema>
 */

import { NextRequest, NextResponse } from 'next/server'
import type { ZodTypeAny, z } from 'zod'

export interface ParseBodyOptions {
  /** Max raw byte size of the JSON body (default 1 MiB). */
  maxBytes?: number
}

export type ParseBodyResult<T> =
  | { value: T; error: null }
  | { value: null; error: NextResponse }

/** Default body size limit for JSON route handlers. */
const DEFAULT_MAX_BYTES = 1_048_576 // 1 MiB

/**
 * Recursively strip prototype-pollution keys (`__proto__`, `constructor`,
 * `prototype`) from a parsed JSON value. Top-level + nested.
 *
 * `JSON.parse` itself ignores `__proto__` since Node 16 (no prototype set
 * from the key), but downstream code that does `Object.assign({}, body)` or
 * `lodash.merge` can still see it as an own property — so we delete it.
 */
function stripPollutionKeys(value: unknown, depth = 0): unknown {
  if (depth > 32 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = stripPollutionKeys(value[i], depth + 1)
    }
    return value
  }
  const obj = value as Record<string, unknown>
  // Use index-access delete to satisfy strict TS — `obj.constructor` is
  // typed as the inherited Function, which the compiler treats as non-optional.
  delete obj['__proto__']
  delete obj['constructor']
  delete obj['prototype']
  for (const key of Object.keys(obj)) {
    obj[key] = stripPollutionKeys(obj[key], depth + 1)
  }
  return obj
}

/**
 * Read + parse a JSON request body with safety baseline. If a Zod schema is
 * provided, validate against it; otherwise return the raw object.
 *
 * Always returns a discriminated union so callers can do:
 *   const { value, error } = await parseJsonBody(req, Schema)
 *   if (error) return error
 *   // value is the validated payload
 */
export async function parseJsonBody<S extends ZodTypeAny>(
  request: NextRequest | Request,
  schema: S,
  options?: ParseBodyOptions
): Promise<ParseBodyResult<z.infer<S>>>
export async function parseJsonBody(
  request: NextRequest | Request,
  schema?: undefined,
  options?: ParseBodyOptions
): Promise<ParseBodyResult<unknown>>
export async function parseJsonBody<S extends ZodTypeAny>(
  request: NextRequest | Request,
  schema?: S,
  options?: ParseBodyOptions
): Promise<ParseBodyResult<unknown>> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES

  // Quick reject on declared content-length so we don't even read the stream.
  const declared = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { value: null, error: NextResponse.json({ error: 'Request body too large' }, { status: 413 }) }
  }

  let raw: string
  try {
    raw = await request.text()
  } catch {
    return { value: null, error: NextResponse.json({ error: 'Failed to read request body' }, { status: 400 }) }
  }

  // Re-check actual size — Content-Length is advisory.
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { value: null, error: NextResponse.json({ error: 'Request body too large' }, { status: 413 }) }
  }

  let parsed: unknown
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    return { value: null, error: NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }) }
  }

  parsed = stripPollutionKeys(parsed)

  if (schema) {
    const result = schema.safeParse(parsed)
    if (!result.success) {
      return {
        value: null,
        error: NextResponse.json(
          { error: 'Validation failed', details: result.error.flatten() },
          { status: 400 }
        ),
      }
    }
    return { value: result.data, error: null }
  }

  return { value: parsed, error: null }
}

/**
 * Parse `searchParams` against a Zod schema. Each entry is presented as a string
 * (multi-valued params become arrays automatically when the schema is an array).
 */
export function parseSearchParams<S extends ZodTypeAny>(
  request: NextRequest | Request,
  schema: S
): { value: z.infer<S>; error: null } | { value: null; error: NextResponse } {
  const url = new URL(request.url)
  const flat: Record<string, string | string[]> = {}
  for (const key of url.searchParams.keys()) {
    if (flat[key] !== undefined) continue
    const all = url.searchParams.getAll(key)
    flat[key] = all.length > 1 ? all : all[0]
  }
  const result = schema.safeParse(flat)
  if (!result.success) {
    return {
      value: null,
      error: NextResponse.json(
        { error: 'Validation failed', details: result.error.flatten() },
        { status: 400 }
      ),
    }
  }
  return { value: result.data, error: null }
}
