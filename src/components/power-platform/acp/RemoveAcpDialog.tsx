'use client'

import { ShieldExclamationIcon } from '@heroicons/react/24/outline'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  describeScope,
  type AcpRemoveItemStatus,
  type AcpRemovePlan,
  type AcpRemoveResult,
  type AcpRemoveTarget,
} from '@/lib/power-platform/acpRemove'

const REMOVE_ENDPOINT = '/api/power-platform/governance/advanced-connector-policies/remove'

interface PreviewResponse {
  plan: AcpRemovePlan
  fingerprint: string
  canExecute: boolean
}

interface ExecuteResponse {
  error?: string
  plan: AcpRemovePlan
  result: AcpRemoveResult
  auditRecorded: boolean
  cacheRefreshed: boolean
}

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: PreviewResponse }

type ExecutionState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'error'; message: string }
  | { status: 'done'; data: ExecuteResponse }

const OUTCOME_HEADLINES: Record<AcpRemoveResult['outcome'], string> = {
  completed: 'Advanced connector policies removed',
  partial: 'Advanced connector policies partly removed',
  failed: 'Removal failed — nothing was changed',
  unknown: 'Removal outcome unknown',
}

const ITEM_STATUS_LABELS: Record<AcpRemoveItemStatus, string> = {
  removed: 'Removed',
  failed: 'Failed',
  unknown: 'Outcome unknown',
}

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  return typeof body?.error === 'string' && body.error ? body.error : `${fallback} (HTTP ${response.status})`
}

function targetQuery(target: AcpRemoveTarget): Record<string, string> {
  return target.kind === 'group' ? { groupId: target.groupId } : { environmentId: target.environmentId }
}

interface RemoveAcpBodyProps {
  target: AcpRemoveTarget
  targetLabel: string
  onRemoved: () => void | Promise<void>
  onRunningChange: (running: boolean) => void
}

async function fetchPreview(target: AcpRemoveTarget): Promise<PreviewState> {
  const params = new URLSearchParams(targetQuery(target))
  try {
    const response = await fetch(`${REMOVE_ENDPOINT}?${params.toString()}`, { cache: 'no-store' })
    if (!response.ok) return { status: 'error', message: await readError(response, 'Preview failed') }
    return { status: 'ready', data: (await response.json()) as PreviewResponse }
  } catch {
    return { status: 'error', message: 'Preview failed. Check your connection and try again.' }
  }
}

/** Mounted only while the dialog is open, so every opening starts with a fresh preview. */
function RemoveAcpBody({ target, targetLabel, onRemoved, onRunningChange }: RemoveAcpBodyProps) {
  const acknowledgeId = useId()
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' })
  const [execution, setExecution] = useState<ExecutionState>({ status: 'idle' })
  const [acknowledged, setAcknowledged] = useState(false)
  const requestSeq = useRef(0)

  const running = execution.status === 'running'
  const isGroup = target.kind === 'group'

  const updateExecution = (next: ExecutionState) => {
    setExecution(next)
    onRunningChange(next.status === 'running')
  }

  useEffect(() => {
    const seq = ++requestSeq.current
    void fetchPreview(target).then((state) => {
      if (seq === requestSeq.current) setPreview(state)
    })
    return () => {
      requestSeq.current += 1
    }
  }, [target])

  const runPreview = async () => {
    const seq = ++requestSeq.current
    setExecution({ status: 'idle' })
    setAcknowledged(false)
    setPreview({ status: 'loading' })
    const state = await fetchPreview(target)
    if (seq === requestSeq.current) setPreview(state)
  }

  const plan = preview.status === 'ready' ? preview.data.plan : null
  const needsAcknowledgement = !!plan?.affectsOtherScopes

  const runRemove = async () => {
    if (preview.status !== 'ready' || running) return
    const { fingerprint } = preview.data
    updateExecution({ status: 'running' })
    try {
      const response = await fetch(REMOVE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...targetQuery(target),
          fingerprint,
          acknowledgeOtherScopes: acknowledged,
        }),
      })
      const body = (await response.json().catch(() => null)) as Partial<ExecuteResponse> | null
      if (body?.result && body.plan) {
        const data = body as ExecuteResponse
        updateExecution({ status: 'done', data })
        if (data.result.outcome !== 'failed') {
          // The outcome is already shown; a failed list refresh must not hide it.
          await Promise.resolve(onRemoved()).catch(() => undefined)
        }
        return
      }
      const message =
        typeof body?.error === 'string' && body.error ? body.error : `Removal failed (HTTP ${response.status})`
      updateExecution({ status: 'error', message })
      // A stale preview must be reviewed again before it can be applied.
      if (response.status === 409) setPreview({ status: 'idle' })
    } catch {
      updateExecution({
        status: 'error',
        message:
          'The response was lost, so the removal may or may not have been applied. Preview again to see the current state before retrying.',
      })
      setPreview({ status: 'idle' })
    }
  }

  const blockedReason = plan?.blockedReason ?? null
  const canExecute =
    preview.status === 'ready' &&
    preview.data.canExecute &&
    !blockedReason &&
    execution.status !== 'done' &&
    (!needsAcknowledgement || acknowledged)

  const liveMessage =
    preview.status === 'loading'
      ? 'Loading preview'
      : running
        ? 'Removing advanced connector policies'
        : execution.status === 'done'
          ? OUTCOME_HEADLINES[execution.data.result.outcome]
          : preview.status === 'ready'
            ? 'Preview ready'
            : ''

  const policyName = (policyId: string) =>
    plan?.policies.find((policy) => policy.policyId === policyId)?.policyName ?? policyId

  return (
    <>
      <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldExclamationIcon className="h-5 w-5" aria-hidden="true" />
            {isGroup ? 'Remove ACP from group and environments' : 'Remove ACP from environment'}
          </DialogTitle>
          <DialogDescription>
            Removes the ConnectorManagement rule set, so connectors are no longer blocked by the
            allowlist. {isGroup ? 'Group: ' : 'Environment: '}
            <span className="font-medium">{targetLabel}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <p role="status" aria-live="polite" className="sr-only">
            {liveMessage}
          </p>

          {preview.status === 'loading' && (
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {isGroup ? 'Reading the group, its environments and their policies…' : 'Reading the environment’s policies…'}
            </p>
          )}
          {preview.status === 'error' && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {preview.message}
            </p>
          )}

          {plan && !blockedReason && (
            <section aria-labelledby="acp-remove-plan-heading" className="space-y-3">
              <h3
                id="acp-remove-plan-heading"
                className="text-sm font-semibold text-gray-900 dark:text-gray-100"
              >
                Policies that will lose their ConnectorManagement rule set
              </h3>
              <ul className="space-y-2 text-sm">
                {plan.policies.map((policy) => (
                  <li
                    key={policy.policyId}
                    className="rounded border border-gray-200 px-3 py-2 dark:border-gray-700"
                  >
                    <p className="font-medium text-gray-900 dark:text-gray-100">
                      {policy.policyName ?? policy.policyId}
                      {policy.isGroupPolicy ? ' (group policy)' : ''}
                    </p>
                    <p className="text-xs text-gray-600 dark:text-gray-400">
                      {policy.connectorCount} allowed connector{policy.connectorCount === 1 ? '' : 's'}
                      {policy.environmentIds.length > 0
                        ? ` • assigned to ${policy.environmentIds.length} environment${policy.environmentIds.length === 1 ? '' : 's'} in this request`
                        : ''}
                    </p>
                    {policy.otherScopes === null && (
                      <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                        Other scopes using this policy could not be read.
                      </p>
                    )}
                    {policy.otherScopes && policy.otherScopes.length > 0 && (
                      <div className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                        <p>Also assigned to, and cleared for:</p>
                        <ul className="list-disc pl-5">
                          {policy.otherScopes.map((scope) => (
                            <li key={`${scope.scopeType}-${scope.scopeId}`} className="break-all">
                              {describeScope(scope)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ul>

              {isGroup && (
                <p className="text-sm text-gray-700 dark:text-gray-300">
                  {plan.environments.length} environment{plan.environments.length === 1 ? '' : 's'} in
                  this group; {plan.environments.filter((environment) => environment.policyIds.length > 0).length}{' '}
                  with an ACP assigned directly. Environments keep their last-applied ACP until each
                  one&apos;s policy is cleared, so both the group policy and these environment policies are removed.
                </p>
              )}
              {plan.policiesWithoutAcpCount > 0 && (
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  {plan.policiesWithoutAcpCount} other assigned polic
                  {plan.policiesWithoutAcpCount === 1 ? 'y has' : 'ies have'} no ConnectorManagement
                  rule set and will not be changed.
                </p>
              )}
              <p className="text-sm text-amber-800 dark:text-amber-200">
                Policy assignments are kept. Re-add the rule set to a policy to enforce an allowlist
                again.
              </p>

              {needsAcknowledgement && (
                <label
                  htmlFor={acknowledgeId}
                  className="flex items-start gap-2 text-sm font-medium text-red-700 dark:text-red-300"
                >
                  <input
                    id={acknowledgeId}
                    type="checkbox"
                    checked={acknowledged}
                    disabled={running || execution.status === 'done'}
                    onChange={(event) => setAcknowledged(event.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I understand that scopes outside this request that share these policies also lose
                    ACP enforcement.
                  </span>
                </label>
              )}
            </section>
          )}

          {blockedReason && (
            <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
              {blockedReason}
            </p>
          )}
          {preview.status === 'ready' && !preview.data.canExecute && !blockedReason && (
            <p className="text-sm text-gray-700 dark:text-gray-300">
              Your portal role can preview this removal but not apply it.
            </p>
          )}
          {execution.status === 'error' && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {execution.message}
            </p>
          )}

          {execution.status === 'done' && (
            <section aria-labelledby="acp-remove-result-heading" className="space-y-3">
              <h3
                id="acp-remove-result-heading"
                className={`text-sm font-semibold ${
                  execution.data.result.outcome === 'completed'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-amber-800 dark:text-amber-200'
                }`}
              >
                {OUTCOME_HEADLINES[execution.data.result.outcome]}
              </h3>
              {execution.data.error && (
                <p className="text-sm text-gray-700 dark:text-gray-300">{execution.data.error}</p>
              )}
              <ul className="space-y-1 text-sm">
                {execution.data.result.items.map((item) => (
                  <li key={item.policyId} className="flex flex-wrap items-baseline gap-2">
                    <span className="text-gray-900 dark:text-gray-100">
                      {item.policyName ?? policyName(item.policyId)}:
                    </span>
                    <span className="font-medium text-gray-700 dark:text-gray-300">
                      {ITEM_STATUS_LABELS[item.status]}
                      {item.upstreamStatus ? ` (HTTP ${item.upstreamStatus})` : ''}
                      {item.status === 'removed' && item.verified === null ? ' — not re-read to confirm' : ''}
                    </span>
                  </li>
                ))}
              </ul>
              {!execution.data.auditRecorded && (
                <p className="text-sm text-amber-800 dark:text-amber-200">
                  The portal audit record for this removal could not be saved.
                </p>
              )}
              {!execution.data.cacheRefreshed && (
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  The policy list may show earlier data for up to five minutes.
                </p>
              )}
            </section>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose className="portal-btn portal-btn-secondary" disabled={running}>
            {execution.status === 'done' ? 'Close' : 'Cancel'}
          </DialogClose>
          {execution.status !== 'done' && (
            <>
              <button
                type="button"
                className="portal-btn portal-btn-secondary"
                onClick={() => void runPreview()}
                disabled={preview.status === 'loading' || running}
              >
                {preview.status === 'ready' ? 'Preview again' : 'Preview'}
              </button>
              <button
                type="button"
                className="portal-btn portal-btn-danger"
                onClick={runRemove}
                disabled={!canExecute || running}
              >
                {running ? 'Removing…' : `Remove ACP from ${targetLabel}`}
              </button>
            </>
          )}
        </DialogFooter>
    </>
  )
}

export interface RemoveAcpDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Environment or environment group to clear. Null while the dialog is closed. */
  target: AcpRemoveTarget | null
  /** Display name of the target, used in headings and the confirm button. */
  targetLabel: string
  /** Called after any removal that changed, or may have changed, a policy. */
  onRemoved: () => void | Promise<void>
}

export default function RemoveAcpDialog({
  open,
  onOpenChange,
  target,
  targetLabel,
  onRemoved,
}: RemoveAcpDialogProps) {
  const [running, setRunning] = useState(false)
  // Callers may pass a fresh object each render; only a changed value restarts the preview.
  const targetKey = target ? JSON.stringify(target) : null
  const stableTarget = useMemo<AcpRemoveTarget | null>(
    () => (targetKey ? (JSON.parse(targetKey) as AcpRemoveTarget) : null),
    [targetKey]
  )

  const handleOpenChange = (next: boolean) => {
    if (running) return
    onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="lg" showClose={!running}>
        {stableTarget && (
          <RemoveAcpBody
            key={targetKey}
            target={stableTarget}
            targetLabel={targetLabel}
            onRemoved={onRemoved}
            onRunningChange={setRunning}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
