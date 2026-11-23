'use client'

import { ArrowPathIcon, UserGroupIcon, UserIcon } from '@heroicons/react/24/outline'
import type { AgentOwnerState } from './useAgentOwner'

interface Props {
  state: AgentOwnerState
  /** Outcome of the last owner change, shown only after a provider-confirmed write. */
  notice?: string | null
  onRefresh: () => void
}

function ownerLabel(state: AgentOwnerState): { text: string; detail: string | null } {
  if (state.status === 'loading') return { text: 'Loading…', detail: null }
  if (state.status === 'error') return { text: 'Unavailable', detail: state.error }
  const { owner } = state
  if (!owner.id) return { text: 'Unknown (no owner reported)', detail: null }
  if (!owner.displayName) return { text: 'Name unavailable', detail: null }
  return { text: owner.displayName, detail: null }
}

/**
 * Current owner of the agent, shown beside the Reassign Owner button. Loading,
 * unknown and unavailable states stay distinct, and an owner id is never shown
 * in place of a name.
 */
export default function AgentOwnerSummary({ state, notice, onRefresh }: Props) {
  const { text, detail } = ownerLabel(state)
  const ownerType = state.status === 'ready' && state.owner.displayName ? state.owner.type : null
  const TypeIcon = ownerType === 'team' ? UserGroupIcon : UserIcon
  return (
    <section aria-label="Agent owner" className="flex min-w-0 max-w-full flex-col gap-1 sm:items-end">
      <div className="flex min-w-0 max-w-full items-center gap-2">
        <p
          className="portal-pill inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm"
          aria-live="polite"
          aria-busy={state.status === 'loading'}
        >
          <TypeIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span className="shrink-0 font-medium">Owner:</span>{' '}
          <span className="min-w-0 truncate" title={state.status === 'ready' && state.owner.displayName ? state.owner.displayName : undefined}>
            {text}
          </span>
          {ownerType && (
            <>{' '}<span className="shrink-0 text-xs">{ownerType === 'team' ? '(team)' : '(user)'}</span></>
          )}
        </p>
        <button
          type="button"
          onClick={onRefresh}
          disabled={state.status === 'loading'}
          aria-label="Refresh owner"
          title="Refresh owner"
          className="portal-btn portal-btn-secondary portal-btn-icon shrink-0 disabled:opacity-50"
        >
          <ArrowPathIcon aria-hidden="true" className={`h-4 w-4 ${state.status === 'loading' ? 'animate-spin motion-reduce:animate-none' : ''}`} />
        </button>
      </div>
      {detail && <p role="alert" className="max-w-full break-words text-xs">{detail}</p>}
      {notice && <p role="status" className="max-w-full break-words text-xs">{notice}</p>}
    </section>
  )
}
