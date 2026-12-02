'use client'

import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'

import { classifyAuthFailure, describeFailureMessage, recoverPortalSession } from '@/lib/clientAuthRecovery'

export type FailureKind = 'session' | 'consent' | 'interaction' | 'access' | 'failed'

export interface ClientFailure {
  kind: FailureKind
  message: string
}

const ACCESS_MESSAGE =
  'You do not have enough access to read this Application Insights resource. Reader access to the resource, and ' +
  'Log Analytics Reader (or equivalent workspace access) on its workspace, are required. Queries run as you.'

/**
 * Turns a failed response into a displayable failure. A 401 flagged
 * `consentRequired` or `interactionRequired` is a resource-level gap that
 * signing in to the portal again cannot fix, so only a genuine session expiry
 * starts the shared recovery; nothing here navigates to a sign-in or sign-out URL.
 */
export function toFailure(status: number, body: unknown, subject: string): ClientFailure {
  const auth = classifyAuthFailure(status, body, subject)
  if (auth) {
    if (auth.kind === 'session') recoverPortalSession()
    return { kind: auth.kind, message: auth.message }
  }
  if ((body as { permissionError?: unknown } | null)?.permissionError === true) {
    return { kind: 'access', message: ACCESS_MESSAGE }
  }
  return { kind: 'failed', message: describeFailureMessage(status, body, subject) }
}

const TITLES: Record<FailureKind, string> = {
  session: 'Sign-in expired',
  consent: 'Administrator consent required',
  interaction: 'Additional sign-in required',
  access: 'Insufficient Application Insights access',
  failed: 'Could not load telemetry',
}

export function FailureNotice({ failure, onRetry, busy }: { failure: ClientFailure; onRetry?: () => void; busy?: boolean }) {
  return (
    <div role="alert" className="portal-card border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4">
      <div className="flex gap-2">
        <ExclamationTriangleIcon className="h-5 w-5 shrink-0 text-(--portal-standard-danger-text)" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-(--portal-standard-danger-text)">{TITLES[failure.kind]}</p>
          <p className="mt-1 text-xs text-(--portal-standard-danger-text) [overflow-wrap:anywhere]">{failure.message}</p>
          {onRetry && failure.kind !== 'session' && (
            <button
              type="button"
              onClick={onRetry}
              disabled={busy}
              className="portal-btn mt-2 inline-flex items-center gap-1.5 text-xs"
            >
              <ArrowPathIcon className={`h-4 w-4 ${busy ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              Try again
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
