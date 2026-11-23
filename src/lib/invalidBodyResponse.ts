import { NextResponse } from 'next/server'
import type { ZodError } from 'zod'

/**
 * 400 response for a request body that failed schema validation. The message
 * names the first offending field so a form can show it; `issues` carries the
 * full list for callers that want per-field detail.
 */
export function invalidBodyResponse(error: ZodError, extra?: Record<string, unknown>): NextResponse {
  const [first] = error.issues
  const field = first?.path.join('.')
  const detail = first ? `${field ? `${field}: ` : ''}${first.message}` : 'Invalid input'
  return NextResponse.json({ ...extra, error: `Invalid request body (${detail})`, issues: error.issues }, { status: 400 })
}
