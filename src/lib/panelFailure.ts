import { resolveAccessState, type AccessState } from '@/lib/accessState'
import { describeFailureMessage } from '@/lib/clientAuthRecovery'
import { readFailureBody } from '@/lib/readFailureBody'

/**
 * A failed panel request, in the two forms a panel can show: the shared access
 * state when the failure is an access problem (expired session, consent, a
 * portal permission, unavailable storage, and so on), otherwise one
 * plain-language sentence. Never a machine code and never raw server text.
 */
export interface PanelFailure {
  message: string
  access: AccessState | null
}

/** Thrown by {@link throwPanelFailure} so a panel's existing `try`/`catch` keeps its shape. */
export class PanelFailureError extends Error {
  readonly failure: PanelFailure

  constructor(failure: PanelFailure) {
    super(failure.message)
    this.name = 'PanelFailureError'
    this.failure = failure
  }
}

export async function readPanelFailure(response: Response, subject: string): Promise<PanelFailure> {
  const body = await readFailureBody(response)
  return {
    message: describeFailureMessage(response.status, body, subject),
    access: resolveAccessState({ status: response.status, body }, { subject, canRetry: true }),
  }
}

/** Call right after `if (!response.ok)`; the panel's `catch` reads the result with {@link failureFromCaught}. */
export async function throwPanelFailure(response: Response, subject: string): Promise<never> {
  throw new PanelFailureError(await readPanelFailure(response, subject))
}

export function failureFromCaught(error: unknown, fallback: string): PanelFailure {
  if (error instanceof PanelFailureError) return error.failure
  return { message: error instanceof Error && error.message ? error.message : fallback, access: null }
}
