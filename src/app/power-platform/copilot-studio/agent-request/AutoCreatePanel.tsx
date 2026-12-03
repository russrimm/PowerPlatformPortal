'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowTopRightOnSquareIcon, CheckCircleIcon, ExclamationTriangleIcon, XCircleIcon } from '@heroicons/react/24/outline'
import { AccessStateNotice } from '@/components/ui/access-state'
import { describeFailureMessage } from '@/lib/clientAuthRecovery'
import { resolveAccessState } from '@/lib/accessState'
import type { ActiveTenant } from '@/lib/hooks/useActiveTenant'
import type { ModernAgentCheck } from '@/lib/copilot-studio/modern-agent-create-contracts'
import { POLL_GIVE_UP_MS } from '@/lib/copilot-studio/modern-agent-create-contracts'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import { useModernAgentCreate, type CreateProblem } from './useModernAgentCreate'

const muted = 'text-[var(--portal-standard-muted)]'
const SUBJECT = 'creating this agent in the selected environment'
const STUDIO_ORIGIN = 'https://copilotstudio.microsoft.com'

const CHECK_LABEL: Record<ModernAgentCheck['status'], string> = { pass: 'Passed', warn: 'Needs attention', block: 'Blocked' }

function CheckList({ checks }: { checks: ModernAgentCheck[] }) {
  return (
    <ul className="space-y-2" aria-label="Environment checks">
      {checks.map(check => {
        const Icon = check.status === 'pass' ? CheckCircleIcon : check.status === 'warn' ? ExclamationTriangleIcon : XCircleIcon
        const tone = check.status === 'pass' ? 'var(--portal-standard-success-fg)'
          : check.status === 'warn' ? 'var(--portal-standard-warning-fg)' : 'var(--portal-standard-danger-fg)'
        return (
          <li key={check.id} className="flex gap-3 text-sm">
            <Icon className="mt-0.5 h-5 w-5 shrink-0" style={{ color: tone }} aria-hidden="true" />
            <span><span className="font-medium">{CHECK_LABEL[check.status]}: {check.title}.</span> <span className={muted}>{check.detail}</span></span>
          </li>
        )
      })}
    </ul>
  )
}

const isCheckList = (value: unknown): value is ModernAgentCheck[] =>
  Array.isArray(value) && value.every(item => item && typeof item === 'object' && typeof (item as ModernAgentCheck).title === 'string'
    && typeof (item as ModernAgentCheck).detail === 'string' && ['pass', 'warn', 'block'].includes((item as ModernAgentCheck).status))

function ProblemView({ problem, onRetry }: { problem: CreateProblem; onRetry: () => void }) {
  if ('message' in problem) return <p role="alert" className="text-sm">{problem.message}</p>
  const access = resolveAccessState({ status: problem.status, body: problem.body }, { subject: SUBJECT, canRetry: true })
  if (access) return <AccessStateNotice state={access} onRetry={onRetry} headingLevel={3} />
  const checks = (problem.body as { checks?: unknown } | null)?.checks
  return (
    <div role="alert" className="space-y-3 text-sm">
      <p>{describeFailureMessage(problem.status, problem.body, 'Copilot Studio')}</p>
      {isCheckList(checks) && <CheckList checks={checks} />}
    </div>
  )
}

/**
 * "Create automatically": check the environment, confirm, then follow the
 * import. Nothing is created until the person checks the confirmation box and
 * presses Create, and the Create button works only for the exact request that
 * was checked.
 */
export default function AutoCreatePanel({ request, tenant, prefixIsDerived, adoptPrefix }: {
  request: ModernAgentRequest
  tenant: ActiveTenant | null
  prefixIsDerived: boolean
  /** Replaces a derived prefix with the environment's publisher prefix and returns the updated request. */
  adoptPrefix: (prefix: string) => ModernAgentRequest | null
}) {
  const { state, check, create, resume, reset } = useModernAgentCreate()
  const [confirmed, setConfirmed] = useState(false)
  const panelRef = useRef<HTMLElement>(null)
  const requestJson = JSON.stringify(request)
  const secondaryTenant = Boolean(tenant && !tenant.isHome)
  const busy = state.phase === 'checking' || state.phase === 'creating'
  const checkedCurrent = state.phase === 'checked' && state.checkedFor === requestJson

  async function runChecks() {
    setConfirmed(false)
    const first = await check(request)
    const publisherBlocked = first?.checks.some(item => item.id === 'publisher' && item.status === 'block')
    if (first && !first.ok && publisherBlocked && prefixIsDerived && first.defaultPublisherPrefix && first.defaultPublisherPrefix !== request.publisherPrefix) {
      const next = adoptPrefix(first.defaultPublisherPrefix)
      if (next) await check(next)
    }
  }

  const studioUrl = state.phase === 'succeeded' && state.agent.studioUrl.startsWith(`${STUDIO_ORIGIN}/`) ? state.agent.studioUrl : null

  // A button that was just pressed is replaced by its result, so focus follows to this panel instead of falling to the top of the page.
  useEffect(() => {
    if (state.phase !== 'idle') panelRef.current?.focus()
  }, [state.phase])

  return (
    <section ref={panelRef} tabIndex={-1} aria-labelledby="auto-create-heading" className="portal-card flex min-w-0 flex-col gap-4 rounded-2xl border p-5 focus:outline-none sm:p-6">
      <div>
        <h3 id="auto-create-heading" className="text-lg font-semibold">Create it for me</h3>
        <p className={`mt-1 text-sm ${muted}`}>
          The portal imports this agent as a new unmanaged solution named <strong>{request.schemaName}</strong>, the same route as{' '}
          <code>pac solution import</code>, using your own sign-in. Nothing existing is changed and the agent is not published.
        </p>
      </div>

      {secondaryTenant ? (
        <p role="note" className="rounded-lg border border-[var(--portal-standard-border)] p-3 text-sm">
          Automatic creation works only in the tenant you signed in to. {tenant?.displayName} is selected, so use the download instead or switch tenants first.
        </p>
      ) : (
        <>
          {(state.phase === 'idle' || state.phase === 'checking' || (state.phase === 'checked' && !checkedCurrent)) && (
            <div className="space-y-3">
              {state.phase === 'checked' && !checkedCurrent && <p role="status" className="text-sm">The review changed after the last check. Run the checks again.</p>}
              <button type="button" onClick={() => void runChecks()} disabled={busy} className="portal-btn portal-btn-secondary min-h-11">
                {state.phase === 'checking' ? 'Checking the environment…' : 'Check the environment'}
              </button>
              <p className={`text-xs ${muted}`}>Read-only: looks for name collisions, the publisher, and your security role. Nothing is created or sent to AI.</p>
              {state.phase === 'checking' && <p role="status" className="text-sm">Checking the environment…</p>}
            </div>
          )}

          {checkedCurrent && state.phase === 'checked' && (
            <div className="space-y-4">
              <CheckList checks={state.result.checks} />
              {state.result.ok ? (
                <>
                  <label className="flex items-start gap-3 text-sm">
                    <input type="checkbox" className="mt-1 h-5 w-5" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
                    <span>Create <strong>{request.displayName}</strong> in this environment now. I reviewed what will be created above.</span>
                  </label>
                  <div className="flex flex-wrap gap-3">
                    <button type="button" disabled={!confirmed || busy} onClick={() => void create(request, state.result.fingerprint)} className="portal-btn portal-btn-primary min-h-11">
                      Create agent
                    </button>
                    <button type="button" onClick={() => void runChecks()} className="portal-btn portal-btn-ghost min-h-11">Check again</button>
                  </div>
                </>
              ) : (
                <>
                  <p role="status" className="text-sm">Nothing was created. Fix the blocked items, using Advanced options on the previous step, then check again.</p>
                  <button type="button" onClick={() => void runChecks()} className="portal-btn portal-btn-secondary min-h-11">Check again</button>
                </>
              )}
            </div>
          )}

          {state.phase === 'creating' && <p role="status" className="text-sm">Sending the package to Dataverse…</p>}

          {state.phase === 'running' && (
            <div role="status" className="space-y-2 text-sm">
              <p className="font-medium">{state.resumed ? 'Checking on the creation that was already started…' : 'Dataverse is importing the agent…'}</p>
              {state.progress !== null && <progress className="h-2 w-full accent-[var(--portal-standard-accent)]" value={state.progress} max={100} aria-label="Import progress" />}
              <p className={muted}>This usually takes a minute or two. You can leave this page; come back here in this browser to see the result. Do not start it again.</p>
              {state.auditWarning && <p>The audit record of the start could not be saved. The import continues. Tell your portal administrator.</p>}
            </div>
          )}

          {state.phase === 'stalled' && (
            <div role="status" className="space-y-3 text-sm">
              <p>The import is still running after {Math.round(POLL_GIVE_UP_MS / 60000)} minutes. Look for the solution <strong>{state.operation.schemaName}</strong> under Solutions in the environment, or check again.</p>
              <button type="button" onClick={() => resume(state.operation)} className="portal-btn portal-btn-secondary min-h-11">Check again</button>
            </div>
          )}

          {state.phase === 'succeeded' && (
            <div role="status" className="space-y-3 text-sm">
              <p className="flex items-center gap-2 text-base font-semibold"><CheckCircleIcon className="h-6 w-6" aria-hidden="true" /> The agent was created.</p>
              <p>The import finished and the agent was found in the environment. It is <strong>not published</strong>.</p>
              {!state.agent.readerPolicyApplied && <p className="font-medium">The reader access policy could not be confirmed. Open the agent, then review Security and sharing before anyone uses it.</p>}
              {state.agent.published && <p className="font-medium">The environment reports this agent as published. Review who can reach it.</p>}
              {studioUrl && (
                <a href={studioUrl} target="_blank" rel="noopener noreferrer" className="portal-btn portal-btn-primary inline-flex min-h-11 items-center gap-2">
                  Open in Copilot Studio <ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden="true" /><span className="sr-only">(new tab)</span>
                </a>
              )}
              <p className={muted}>Next: bind connections, evaluate the agent, share it, then publish. Those steps stay manual.</p>
            </div>
          )}

          {state.phase === 'failed' && (
            <div role="alert" className="space-y-3 text-sm">
              <p>{state.message}</p>
              <button type="button" onClick={reset} className="portal-btn portal-btn-secondary min-h-11">Start over</button>
            </div>
          )}

          {state.phase === 'problem' && (
            <div className="space-y-3">
              <ProblemView problem={state.problem} onRetry={() => void runChecks()} />
              <button type="button" onClick={reset} className="portal-btn portal-btn-secondary min-h-11">Start over</button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
