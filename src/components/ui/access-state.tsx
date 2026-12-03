'use client'

import {
  ArrowPathIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  KeyIcon,
  LockClosedIcon,
  ServerStackIcon,
  ShieldExclamationIcon,
  UserGroupIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline'
import { useCallback, useId, useState, type ComponentType, type SVGProps } from 'react'

import type { AccessCause, AccessState, AccessTone } from '@/lib/accessState'
import { recoverPortalSession } from '@/lib/clientAuthRecovery'

type Icon = ComponentType<SVGProps<SVGSVGElement> & { title?: string }>

const ICONS: Record<AccessCause, Icon> = {
  portal_permission: LockClosedIcon,
  consent_required: KeyIcon,
  interaction_required: ShieldExclamationIcon,
  session_expired: ClockIcon,
  service_denied: LockClosedIcon,
  dataverse_role: UserGroupIcon,
  service_unavailable: ExclamationTriangleIcon,
  storage_unavailable: ServerStackIcon,
  not_configured: WrenchScrewdriverIcon,
  no_data: InformationCircleIcon,
}

const TONE_CLASS: Record<AccessTone, string> = {
  warning: 'portal-severity-warning',
  info: 'portal-severity-info',
  danger: 'portal-severity-critical',
}

type CopyState = 'idle' | 'copied' | 'manual'

export interface AccessStateNoticeProps {
  state: AccessState
  /** `compact` is plain text for a tile: it has no controls, so it can sit inside a link. */
  variant?: 'panel' | 'compact'
  /** Runs the failed request again. Only used when the state's action is a retry. */
  onRetry?: () => void
  headingLevel?: 2 | 3 | 4
  className?: string
}

const BUTTON = 'portal-btn portal-btn-primary portal-btn-sm'
const SECONDARY = 'portal-btn portal-btn-ghost portal-btn-sm'

function GuideLink({ state, className }: { state: AccessState; className: string }) {
  return (
    <a href={state.guide.href} target="_blank" rel="noopener noreferrer" className={className}>
      {state.guide.label}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

/**
 * The one presentation for "why can't I see this": a plain-language title, the
 * cause, who can fix it, and a single primary next action. Built from an
 * `AccessState`, which only ever carries fixed wording and static names, so it
 * is safe to show to a user who lacks access. It explains; it grants nothing.
 */
export function AccessStateNotice({ state, variant = 'panel', onRetry, headingLevel = 2, className = '' }: AccessStateNoticeProps) {
  const headingId = useId()
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const Icon = ICONS[state.cause]
  const requestText = state.action.text ?? ''

  const copyRequest = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(requestText)
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    }
  }, [requestText])

  if (variant === 'compact') {
    return (
      <span className={`flex min-w-0 flex-col ${className}`} data-access-cause={state.cause}>
        <span className="mt-1 flex items-center gap-1.5 text-lg font-semibold">
          <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{state.compactTitle}</span>
        </span>
        <span className="portal-standard-muted mt-1 text-xs break-words">{state.compactNote}</span>
      </span>
    )
  }

  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4'
  const { action } = state
  const primaryIsGuide = action.kind === 'guide'

  return (
    <section
      aria-labelledby={headingId}
      role={state.tone === 'info' ? 'status' : 'alert'}
      data-access-cause={state.cause}
      className={`portal-severity-surface ${TONE_CLASS[state.tone]} min-w-0 p-4 text-sm ${className}`}
    >
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <Heading id={headingId} className="text-base font-semibold">{state.title}</Heading>
            <p className="mt-1 break-words">{state.summary}</p>
          </div>

          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
            <dt className="font-medium">Who can fix this</dt>
            <dd className="break-words">{state.fixerLabel}</dd>
            {state.requirement && (
              <>
                <dt className="font-medium">What is needed</dt>
                <dd className="break-words">{state.requirement}</dd>
              </>
            )}
          </dl>

          {state.detail && <p className="break-words">{state.detail}</p>}

          {action.kind !== 'none' && (
            <div className="flex flex-wrap items-center gap-2">
              {action.kind === 'sign-in' && (
                <button type="button" className={BUTTON} onClick={() => recoverPortalSession()}>{action.label}</button>
              )}
              {action.kind === 'copy-request' && (
                <button type="button" className={BUTTON} onClick={() => void copyRequest()}>{action.label}</button>
              )}
              {action.kind === 'retry' && (
                <button type="button" className={`${BUTTON} inline-flex items-center gap-2`} onClick={onRetry}>
                  <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
                  {action.label}
                </button>
              )}
              {primaryIsGuide ? <GuideLink state={state} className={BUTTON} /> : <GuideLink state={state} className={SECONDARY} />}
            </div>
          )}

          <p role="status" aria-live="polite" className="text-xs">
            {copyState === 'copied' && 'Request copied. Paste it into a message to your administrator.'}
            {copyState === 'manual' && 'Your browser blocked copying. Select the text below and copy it.'}
          </p>
          {copyState === 'manual' && (
            <textarea
              readOnly
              rows={6}
              value={requestText}
              aria-label="Request for your administrator"
              className="portal-input portal-standard-input w-full rounded-lg px-3 py-2 text-xs"
              onFocus={event => event.currentTarget.select()}
            />
          )}
        </div>
      </div>
    </section>
  )
}
