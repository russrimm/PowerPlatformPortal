'use client'

import { ArrowRightIcon, DocumentDuplicateIcon } from '@heroicons/react/24/outline'
import { useCallback, useId, useMemo, useRef, useState } from 'react'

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
import { useApiData } from '@/lib/apiClient'
import type {
  AcpCopyPlan,
  AcpCopyResult,
  AcpCopyScope,
  AcpCopyStep,
} from '@/lib/power-platform/acpCopy'

const COPY_ENDPOINT = '/api/power-platform/governance/advanced-connector-policies/copy'
const GROUPS_ENDPOINT = '/api/power-platform/environmentmanagement/environment-groups'

interface EnvironmentGroup {
  id?: string
  displayName?: string
}

interface PreviewResponse {
  plan: AcpCopyPlan
  fingerprint: string
  canExecute: boolean
}

interface ExecuteResponse {
  error?: string
  plan: AcpCopyPlan
  result: AcpCopyResult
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

const STEP_LABELS: Record<AcpCopyStep['id'], string> = {
  createPolicy: 'Create a policy for the target group',
  assignPolicy: 'Assign the new policy to the target group',
  copyRuleSets: 'Copy rule sets into the target policy',
  syncActions: 'Copy connector action restrictions',
}

const STEP_STATUS_LABELS: Record<AcpCopyStep['status'], string> = {
  succeeded: 'Succeeded',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  skipped: 'Skipped',
}

const OUTCOME_HEADLINES: Record<AcpCopyResult['outcome'], string> = {
  completed: 'Copy completed',
  partial: 'Copy partly applied',
  failed: 'Copy failed — nothing was changed',
  unknown: 'Copy outcome unknown',
}

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  return typeof body?.error === 'string' && body.error ? body.error : `${fallback} (HTTP ${response.status})`
}

function NameList({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <span className="text-gray-500 dark:text-gray-400">{empty}</span>
  return <span className="break-words font-mono text-xs">{items.join(', ')}</span>
}

function PlanSummary({
  plan,
  sourceName,
  targetName,
}: {
  plan: AcpCopyPlan
  sourceName: string
  targetName: string
}) {
  const diff = plan.connectorDiff
  return (
    <section aria-labelledby="acp-copy-plan-heading" className="space-y-3">
      <h3 id="acp-copy-plan-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        What will change
      </h3>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="font-medium text-gray-600 dark:text-gray-400">Source policy</dt>
        <dd className="break-words text-gray-900 dark:text-gray-100">
          {plan.source.policyName ?? plan.source.policyId} <span className="text-gray-500">({sourceName})</span>
        </dd>
        <dt className="font-medium text-gray-600 dark:text-gray-400">Target</dt>
        <dd className="break-words text-gray-900 dark:text-gray-100">
          {plan.mode === 'create'
            ? `Creates “${plan.newPolicyName}” and assigns it to ${targetName}`
            : `Updates “${plan.target.policyName ?? plan.target.policyId}”, the policy assigned to ${targetName}`}
        </dd>
        <dt className="font-medium text-gray-600 dark:text-gray-400">Rule sets copied</dt>
        <dd>
          <NameList items={plan.ruleSetsToCopy} empty="None" />
        </dd>
        {plan.mode === 'patch' && (
          <>
            <dt className="font-medium text-gray-600 dark:text-gray-400">Replaced on target</dt>
            <dd>
              <NameList items={plan.ruleSetsReplaced} empty="None" />
            </dd>
            <dt className="font-medium text-gray-600 dark:text-gray-400">Kept on target</dt>
            <dd>
              <NameList items={plan.ruleSetsKept} empty="None" />
            </dd>
          </>
        )}
        {diff && (
          <>
            <dt className="font-medium text-gray-600 dark:text-gray-400">Connector allowlist</dt>
            <dd className="text-gray-900 dark:text-gray-100">
              {plan.source.connectorCount} connector{plan.source.connectorCount === 1 ? '' : 's'},{' '}
              {plan.source.restrictedActionConnectorCount} with restricted actions
              {plan.mode === 'patch' && ` (target currently allows ${plan.target.connectorCount})`}
            </dd>
            <dt className="font-medium text-gray-600 dark:text-gray-400">Connectors added</dt>
            <dd>
              <NameList items={diff.added} empty="None" />
            </dd>
            {plan.mode === 'patch' && (
              <>
                <dt className="font-medium text-gray-600 dark:text-gray-400">Connectors blocked</dt>
                <dd>
                  <NameList items={diff.removed} empty="None" />
                </dd>
                <dt className="font-medium text-gray-600 dark:text-gray-400">Actions changed</dt>
                <dd>
                  <NameList items={diff.actionsChanged} empty="None" />
                </dd>
              </>
            )}
          </>
        )}
      </dl>
      {plan.warnings.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100">
          <p className="font-medium">Review before copying</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {plan.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function ResultSummary({ data }: { data: ExecuteResponse }) {
  const { result } = data
  const success = result.outcome === 'completed' && result.verification.status === 'matched'
  return (
    <section aria-labelledby="acp-copy-result-heading" className="space-y-3">
      <h3
        id="acp-copy-result-heading"
        className={`text-sm font-semibold ${
          success ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-200'
        }`}
      >
        {OUTCOME_HEADLINES[result.outcome]}
      </h3>
      {data.error && <p className="text-sm text-gray-700 dark:text-gray-300">{data.error}</p>}
      {result.targetPolicyId && (
        <p className="text-sm text-gray-700 dark:text-gray-300">
          Target policy ID: <span className="break-all font-mono text-xs">{result.targetPolicyId}</span>
        </p>
      )}
      <ol className="space-y-1 text-sm">
        {result.steps.map((step) => (
          <li key={step.id} className="flex flex-wrap items-baseline gap-2">
            <span className="text-gray-900 dark:text-gray-100">{STEP_LABELS[step.id]}:</span>
            <span className="font-medium text-gray-700 dark:text-gray-300">
              {STEP_STATUS_LABELS[step.status]}
              {step.upstreamStatus ? ` (HTTP ${step.upstreamStatus})` : ''}
            </span>
          </li>
        ))}
      </ol>
      {result.actionsUpdated.length > 0 && (
        <p className="text-sm text-gray-700 dark:text-gray-300">
          Action restrictions updated on: <NameList items={result.actionsUpdated} empty="None" />
        </p>
      )}
      {result.connectorsMissingInTarget.length > 0 && (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          Not on the target allowlist, so their actions were not copied:{' '}
          <NameList items={result.connectorsMissingInTarget} empty="None" />
        </p>
      )}
      {result.verification.status === 'matched' && (
        <p className="text-sm text-gray-700 dark:text-gray-300">
          Verified: connector actions on the target match the source.
        </p>
      )}
      {result.verification.status === 'unavailable' && (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          The target policy could not be re-read, so the copied actions are not verified.
        </p>
      )}
      {result.verification.status === 'mismatched' && (
        <div className="text-sm text-amber-800 dark:text-amber-200">
          <p>These connectors still differ from the source:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {result.verification.mismatches.map((mismatch) => (
              <li key={mismatch.connector}>
                <span className="font-mono text-xs">{mismatch.connector}</span> — source {mismatch.source}; target{' '}
                {mismatch.target ?? 'not on allowlist'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!data.auditRecorded && (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          The portal audit record for this copy could not be saved.
        </p>
      )}
      {!data.cacheRefreshed && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          The policy list may show earlier data for up to five minutes.
        </p>
      )}
    </section>
  )
}

export interface CopyAcpDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called after any copy that changed, or may have changed, the target. */
  onCopied: () => void | Promise<void>
}

export default function CopyAcpDialog({ open, onOpenChange, onCopied }: CopyAcpDialogProps) {
  const sourceId = useId()
  const targetId = useId()
  const [sourceGroupId, setSourceGroupId] = useState('')
  const [targetGroupId, setTargetGroupId] = useState('')
  const [scope, setScope] = useState<AcpCopyScope>('all')
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' })
  const [execution, setExecution] = useState<ExecutionState>({ status: 'idle' })
  const requestSeq = useRef(0)

  const { data: groupsData, error: groupsError, isLoading: groupsLoading } = useApiData<{
    value?: EnvironmentGroup[]
  }>(open ? GROUPS_ENDPOINT : null, { dedupingInterval: 300_000 })

  const groups = useMemo(
    () =>
      (groupsData?.value ?? [])
        .filter((group): group is EnvironmentGroup & { id: string } => typeof group.id === 'string' && !!group.id)
        .sort((a, b) => (a.displayName ?? a.id).localeCompare(b.displayName ?? b.id)),
    [groupsData]
  )
  const groupName = useCallback(
    (id: string) => groups.find((group) => group.id === id)?.displayName ?? id,
    [groups]
  )

  const running = execution.status === 'running'

  // Any change to what is being copied invalidates the reviewed preview.
  const resetReview = () => {
    requestSeq.current += 1
    setPreview({ status: 'idle' })
    setExecution({ status: 'idle' })
  }

  const handleOpenChange = (next: boolean) => {
    if (running) return
    if (!next) {
      resetReview()
      setSourceGroupId('')
      setTargetGroupId('')
      setScope('all')
    }
    onOpenChange(next)
  }

  const canPreview = !!sourceGroupId && !!targetGroupId && sourceGroupId !== targetGroupId && !running

  const runPreview = async () => {
    const seq = ++requestSeq.current
    setExecution({ status: 'idle' })
    setPreview({ status: 'loading' })
    const params = new URLSearchParams({ sourceGroupId, targetGroupId, scope })
    try {
      const response = await fetch(`${COPY_ENDPOINT}?${params.toString()}`, { cache: 'no-store' })
      if (seq !== requestSeq.current) return
      if (!response.ok) {
        setPreview({ status: 'error', message: await readError(response, 'Preview failed') })
        return
      }
      const data = (await response.json()) as PreviewResponse
      if (seq === requestSeq.current) setPreview({ status: 'ready', data })
    } catch {
      if (seq === requestSeq.current) {
        setPreview({ status: 'error', message: 'Preview failed. Check your connection and try again.' })
      }
    }
  }

  const runCopy = async () => {
    if (preview.status !== 'ready' || running) return
    const { plan, fingerprint } = preview.data
    setExecution({ status: 'running' })
    try {
      const response = await fetch(COPY_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceGroupId: plan.sourceGroupId,
          targetGroupId: plan.targetGroupId,
          scope: plan.scope,
          fingerprint,
        }),
      })
      const body = (await response.json().catch(() => null)) as Partial<ExecuteResponse> | null
      if (body?.result && body.plan) {
        const data = body as ExecuteResponse
        setExecution({ status: 'done', data })
        if (data.result.outcome !== 'failed') {
          // The copy outcome is already shown; a failed list refresh must not hide it.
          await Promise.resolve(onCopied()).catch(() => undefined)
        }
        return
      }
      const message =
        typeof body?.error === 'string' && body.error ? body.error : `Copy failed (HTTP ${response.status})`
      setExecution({ status: 'error', message })
      // A stale preview must be reviewed again before it can be applied.
      if (response.status === 409) setPreview({ status: 'idle' })
    } catch {
      setExecution({
        status: 'error',
        message:
          'The response was lost, so the copy may or may not have been applied. Preview again to see the current state before retrying.',
      })
      setPreview({ status: 'idle' })
    }
  }

  const plan = preview.status === 'ready' ? preview.data.plan : null
  const blockedReason = plan?.blockedReason ?? null
  const canExecute =
    preview.status === 'ready' && preview.data.canExecute && !blockedReason && execution.status !== 'done'

  const liveMessage =
    preview.status === 'loading'
      ? 'Loading preview'
      : running
        ? 'Copying policy'
        : execution.status === 'done'
          ? OUTCOME_HEADLINES[execution.data.result.outcome]
          : preview.status === 'ready'
            ? 'Preview ready'
            : ''

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="lg" showClose={!running}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DocumentDuplicateIcon className="h-5 w-5" aria-hidden="true" />
            Copy policy between environment groups
          </DialogTitle>
          <DialogDescription>
            Copies the rule sets from the policy assigned to one environment group, including each
            connector&apos;s allowed actions, to another group.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <p role="status" aria-live="polite" className="sr-only">
            {liveMessage}
          </p>

          {groupsError && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              Environment groups could not be loaded.
            </p>
          )}

          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_1fr]">
            <div className="space-y-1">
              <label htmlFor={sourceId} className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                Copy from
              </label>
              <select
                id={sourceId}
                value={sourceGroupId}
                disabled={groupsLoading || running}
                onChange={(event) => {
                  setSourceGroupId(event.target.value)
                  resetReview()
                }}
                className="portal-input w-full px-3 py-2 text-sm"
              >
                <option value="">{groupsLoading ? 'Loading groups…' : 'Select a source group'}</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.displayName ?? group.id}
                  </option>
                ))}
              </select>
            </div>
            <ArrowRightIcon className="hidden h-5 w-5 self-center text-gray-400 sm:block" aria-hidden="true" />
            <div className="space-y-1">
              <label htmlFor={targetId} className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                Copy to
              </label>
              <select
                id={targetId}
                value={targetGroupId}
                disabled={groupsLoading || running}
                onChange={(event) => {
                  setTargetGroupId(event.target.value)
                  resetReview()
                }}
                className="portal-input w-full px-3 py-2 text-sm"
              >
                <option value="">{groupsLoading ? 'Loading groups…' : 'Select a target group'}</option>
                {groups
                  .filter((group) => group.id !== sourceGroupId)
                  .map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.displayName ?? group.id}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <fieldset className="space-y-2" disabled={running}>
            <legend className="text-sm font-medium text-gray-700 dark:text-gray-300">What to copy</legend>
            <label className="flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200">
              <input
                type="radio"
                name="acp-copy-scope"
                value="all"
                checked={scope === 'all'}
                onChange={() => {
                  setScope('all')
                  resetReview()
                }}
                className="mt-0.5"
              />
              <span>
                All rule sets
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  Creates a policy for the target group if it has none.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200">
              <input
                type="radio"
                name="acp-copy-scope"
                value="connectors"
                checked={scope === 'connectors'}
                onChange={() => {
                  setScope('connectors')
                  resetReview()
                }}
                className="mt-0.5"
              />
              <span>
                Connector rules only
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  Copies only the ConnectorManagement rule set. Creates a policy with just those rules
                  if the target group has none.
                </span>
              </span>
            </label>
          </fieldset>

          {preview.status === 'loading' && (
            <p className="text-sm text-gray-600 dark:text-gray-400">Reading both policies…</p>
          )}
          {preview.status === 'error' && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {preview.message}
            </p>
          )}
          {plan && (
            <PlanSummary
              plan={plan}
              sourceName={groupName(plan.sourceGroupId)}
              targetName={groupName(plan.targetGroupId)}
            />
          )}
          {blockedReason && (
            <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
              {blockedReason}
            </p>
          )}
          {preview.status === 'ready' && !preview.data.canExecute && !blockedReason && (
            <p className="text-sm text-gray-700 dark:text-gray-300">
              Your portal role can preview this copy but not apply it.
            </p>
          )}
          {execution.status === 'error' && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {execution.message}
            </p>
          )}
          {execution.status === 'done' && <ResultSummary data={execution.data} />}
        </DialogBody>
        <DialogFooter>
          <DialogClose className="portal-btn portal-btn-secondary" disabled={running}>
            {execution.status === 'done' ? 'Close' : 'Cancel'}
          </DialogClose>
          <button
            type="button"
            className="portal-btn portal-btn-secondary"
            onClick={runPreview}
            disabled={!canPreview || preview.status === 'loading'}
          >
            {preview.status === 'ready' ? 'Preview again' : 'Preview'}
          </button>
          {execution.status !== 'done' && (
            <button
              type="button"
              className="portal-btn portal-btn-primary"
              onClick={runCopy}
              disabled={!canExecute || running}
            >
              {running
                ? 'Copying…'
                : plan
                  ? `Copy to ${groupName(plan.targetGroupId)}`
                  : 'Copy'}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
