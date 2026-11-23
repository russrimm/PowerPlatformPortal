'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

import { useApiData } from '@/lib/apiClient'

type RuleInputKind =
  | { kind: 'boolean' }
  | { kind: 'integer'; min?: number; max?: number; sentinelUnlimited?: number }
  | { kind: 'enum'; options: { value: string; label: string }[] }
  | { kind: 'duration' }
  | { kind: 'string'; multiline?: boolean }

interface RuleInputDef {
  id: string
  label: string
  description: string
  defaultValue: string
  type: RuleInputKind
}

interface RuleDef {
  type: string
  resourceType: string
  category: string
  subcategory: string
  inputs: RuleInputDef[]
}

interface RuleCatalogResponse {
  rules?: RuleDef[]
}

interface EnvironmentGroup {
  id?: string
  displayName?: string
  properties?: { displayName?: string }
}

interface EnvironmentGroupsResponse {
  value?: EnvironmentGroup[]
}

export interface AssignablePolicy {
  id?: string
  name?: string
}

interface CreateRuleSetModalProps {
  isOpen: boolean
  onClose: () => void
  /** Rule-based policies the new rule set can be attached to. */
  policies: AssignablePolicy[]
  /** Called after a successful create so the parent can refresh its lists. */
  onCreated?: (ruleSetId: string | null) => void
}

interface InputState {
  enabled: boolean
  value: string
}

function inputKey(rule: RuleDef, input: RuleInputDef): string {
  return `${rule.type}|${rule.resourceType}|${input.id}`
}

function groupLabel(group: EnvironmentGroup): string {
  return group.displayName || group.properties?.displayName || group.id || 'Unnamed group'
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: string
    details?: { error?: { message?: string } }
  }
  return body?.details?.error?.message ?? body?.error ?? fallback
}

export default function CreateRuleSetModal({
  isOpen,
  onClose,
  policies,
  onCreated,
}: CreateRuleSetModalProps) {
  const { data: catalogData, isLoading: catalogLoading } = useApiData<RuleCatalogResponse>(
    isOpen ? '/api/power-platform/governance/environment-groups/rule-catalog' : null,
    { dedupingInterval: 600_000 },
  )

  const { data: groupsData, isLoading: groupsLoading } = useApiData<EnvironmentGroupsResponse>(
    isOpen ? '/api/power-platform/environmentmanagement/environment-groups' : null,
    { dedupingInterval: 300_000 },
  )

  const rules = useMemo(
    () => (Array.isArray(catalogData?.rules) ? catalogData.rules : []),
    [catalogData],
  )

  const groups = useMemo(
    () => (Array.isArray(groupsData?.value) ? groupsData.value.filter((g) => !!g.id) : []),
    [groupsData],
  )

  const [groupId, setGroupId] = useState('')
  const [inputs, setInputs] = useState<Record<string, InputState>>({})
  const [selectedPolicyIds, setSelectedPolicyIds] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)

  // Reset everything when the modal closes so the next open starts clean.
  useEffect(() => {
    if (isOpen) return
    setGroupId('')
    setInputs({})
    setSelectedPolicyIds([])
    setSubmitting(false)
    setError(null)
    setWarning(null)
  }, [isOpen])

  const setInputState = useCallback((key: string, patch: Partial<InputState>, fallback: string) => {
    setInputs((current) => {
      const existing = current[key] ?? { enabled: false, value: fallback }
      return { ...current, [key]: { ...existing, ...patch } }
    })
  }, [])

  const enabledCount = useMemo(
    () => Object.values(inputs).filter((state) => state.enabled).length,
    [inputs],
  )

  const groupedByCategory = useMemo(() => {
    const byCategory = new Map<string, RuleDef[]>()
    for (const rule of rules) {
      const list = byCategory.get(rule.category) ?? []
      list.push(rule)
      byCategory.set(rule.category, list)
    }
    return Array.from(byCategory.entries())
  }, [rules])

  const buildParameters = useCallback(() => {
    const parameters: Array<{
      type: string
      resourceType: string
      hasStagedChanges: boolean
      value: Array<{ id: string; value: string }>
    }> = []

    for (const rule of rules) {
      const values = rule.inputs
        .map((input) => {
          const state = inputs[inputKey(rule, input)]
          if (!state?.enabled) return null
          return { id: input.id, value: state.value }
        })
        .filter((entry): entry is { id: string; value: string } => entry !== null)

      if (values.length === 0) continue

      parameters.push({
        type: rule.type,
        resourceType: rule.resourceType,
        hasStagedChanges: true,
        value: values,
      })
    }

    return parameters
  }, [rules, inputs])

  const assignToPolicies = useCallback(
    async (ruleSetId: string): Promise<string[]> => {
      const failures: string[] = []

      for (const policyId of selectedPolicyIds) {
        const policy = policies.find((p) => p.id === policyId)
        if (!policy?.name) {
          failures.push(`${policyId} (policy name unavailable)`)
          continue
        }

        const response = await fetch(
          `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(policyId)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: policy.name, ruleSets: [{ id: ruleSetId }] }),
          },
        )

        if (!response.ok) {
          failures.push(
            `${policy.name}: ${await readApiError(response, `HTTP ${response.status}`)}`,
          )
        }
      }

      return failures
    },
    [selectedPolicyIds, policies],
  )

  const handleSubmit = useCallback(async () => {
    if (!groupId) {
      setError('Select an environment group.')
      return
    }

    const parameters = buildParameters()
    if (parameters.length === 0) {
      setError('Enable at least one rule before creating the rule set.')
      return
    }

    setSubmitting(true)
    setError(null)
    setWarning(null)

    try {
      const createResponse = await fetch(
        `/api/power-platform/governance/environment-groups/${encodeURIComponent(groupId)}/rule-set`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parameters }),
        },
      )

      if (!createResponse.ok) {
        throw new Error(
          await readApiError(createResponse, `Create failed (${createResponse.status})`),
        )
      }

      const created = (await createResponse.json().catch(() => ({}))) as { id?: string | null }
      const ruleSetId = typeof created.id === 'string' && created.id ? created.id : null

      let assignmentWarning: string | null = null

      if (selectedPolicyIds.length > 0) {
        if (!ruleSetId) {
          assignmentWarning =
            'Rule set created, but Power Platform did not return its id, so it was not attached to the selected policies. Attach it from the policy details panel.'
        } else {
          const failures = await assignToPolicies(ruleSetId)
          if (failures.length > 0) {
            assignmentWarning = `Rule set created, but assignment failed for: ${failures.join('; ')}`
          }
        }
      }

      onCreated?.(ruleSetId)

      // Keep the dialog open when the admin still needs to act on something.
      if (assignmentWarning) setWarning(assignmentWarning)
      else onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create failed')
    } finally {
      setSubmitting(false)
    }
  }, [groupId, buildParameters, selectedPolicyIds, assignToPolicies, onCreated, onClose])

  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !submitting) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) shadow-xl"
        onEscapeKeyDown={(event) => { if (submitting) event.preventDefault() }}
        onInteractOutside={(event) => { if (submitting) event.preventDefault() }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-(--portal-standard-border) px-5 py-4">
          <div>
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
              Create rule set
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-(--portal-standard-muted)">
              Rule sets are created against an environment group, then optionally attached to
              rule-based policies.
            </DialogDescription>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 hover:text-(--portal-standard-muted)"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div>
            <label
              htmlFor="create-rule-set-group"
              className="mb-1 block text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)"
            >
              Environment group
            </label>
            <select
              id="create-rule-set-group"
              value={groupId}
              onChange={(e) => {
                setGroupId(e.target.value)
                setError(null)
              }}
              disabled={submitting || groupsLoading}
              className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm"
            >
              <option value="">
                {groupsLoading ? 'Loading environment groups…' : 'Select an environment group…'}
              </option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {groupLabel(group)}
                </option>
              ))}
            </select>
            {!groupsLoading && groups.length === 0 && (
              <p className="mt-1 text-xs text-(--portal-standard-warning-text)">
                No environment groups found. Create an environment group first.
              </p>
            )}
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
                Rules
              </h3>
              <span className="text-xs text-(--portal-standard-muted)">
                {enabledCount} enabled
              </span>
            </div>

            {catalogLoading && (
              <div className="flex items-center gap-2 p-3 text-sm text-(--portal-standard-muted)">
                <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-t-2 border-(--portal-standard-info-text)" />
                Loading rule catalog…
              </div>
            )}

            <div className="space-y-4">
              {groupedByCategory.map(([category, categoryRules]) => (
                <div key={category} className="rounded border border-(--portal-standard-border)">
                  <div className="border-b border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-2 text-xs font-semibold text-(--portal-standard-text)">
                    {category}
                  </div>
                  <div className="divide-y divide-(--portal-standard-border)">
                    {categoryRules.map((rule) =>
                      rule.inputs.map((input) => {
                        const key = inputKey(rule, input)
                        const state = inputs[key] ?? { enabled: false, value: input.defaultValue }

                        return (
                          <div key={key} className="px-3 py-2.5">
                            <label className="flex items-start gap-2">
                              <input
                                type="checkbox"
                                checked={state.enabled}
                                disabled={submitting}
                                onChange={(e) => {
                                  setInputState(key, { enabled: e.target.checked }, input.defaultValue)
                                  setError(null)
                                }}
                                className="mt-0.5 h-4 w-4 shrink-0"
                              />
                              <span className="min-w-0">
                                <span className="block text-sm font-medium text-(--portal-standard-text)">
                                  {input.label}
                                </span>
                                <span className="block text-xs text-(--portal-standard-muted)">
                                  {input.description}
                                </span>
                                <span className="mt-0.5 block font-mono text-[10px] text-(--portal-standard-muted)">
                                  {rule.subcategory} • {rule.type}/{rule.resourceType}
                                </span>
                              </span>
                            </label>

                            {state.enabled && (
                              <div className="mt-2 pl-6">
                                {input.type.kind === 'boolean' ? (
                                  <select
                                    aria-label={`Value for ${input.label}`}
                                    value={state.value}
                                    disabled={submitting}
                                    onChange={(e) =>
                                      setInputState(key, { value: e.target.value }, input.defaultValue)
                                    }
                                    className="rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-xs"
                                  >
                                    <option value="true">true</option>
                                    <option value="false">false</option>
                                  </select>
                                ) : input.type.kind === 'enum' ? (
                                  <select
                                    aria-label={`Value for ${input.label}`}
                                    value={state.value}
                                    disabled={submitting}
                                    onChange={(e) =>
                                      setInputState(key, { value: e.target.value }, input.defaultValue)
                                    }
                                    className="rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-xs"
                                  >
                                    {input.type.options.map((option) => (
                                      <option key={option.value} value={option.value}>
                                        {option.label}
                                      </option>
                                    ))}
                                  </select>
                                ) : input.type.kind === 'integer' ? (
                                  <input
                                    aria-label={`Value for ${input.label}`}
                                    type="number"
                                    value={state.value}
                                    disabled={submitting}
                                    min={input.type.min}
                                    max={input.type.max}
                                    onChange={(e) =>
                                      setInputState(key, { value: e.target.value }, input.defaultValue)
                                    }
                                    className="w-40 rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-xs"
                                  />
                                ) : input.type.kind === 'string' && input.type.multiline ? (
                                  <textarea
                                    aria-label={`Value for ${input.label}`}
                                    value={state.value}
                                    disabled={submitting}
                                    rows={3}
                                    onChange={(e) =>
                                      setInputState(key, { value: e.target.value }, input.defaultValue)
                                    }
                                    className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 font-mono text-xs"
                                  />
                                ) : (
                                  <input
                                    aria-label={`Value for ${input.label}`}
                                    type="text"
                                    value={state.value}
                                    disabled={submitting}
                                    placeholder={
                                      input.type.kind === 'duration' ? 'd.hh:mm:ss' : undefined
                                    }
                                    onChange={(e) =>
                                      setInputState(key, { value: e.target.value }, input.defaultValue)
                                    }
                                    className="w-56 rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 font-mono text-xs"
                                  />
                                )}
                              </div>
                            )}
                          </div>
                        )
                      }),
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
              Assign to rule-based policies (optional)
            </h3>
            {policies.filter((policy) => !!policy.id).length === 0 ? (
              <p className="text-xs text-(--portal-standard-muted)">
                No rule-based policies available.
              </p>
            ) : (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-(--portal-standard-border) p-2">
                {policies
                  .filter((policy) => !!policy.id)
                  .map((policy) => (
                    <label key={policy.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        disabled={submitting}
                        checked={selectedPolicyIds.includes(policy.id!)}
                        onChange={(e) =>
                          setSelectedPolicyIds((current) =>
                            e.target.checked
                              ? [...current, policy.id!]
                              : current.filter((id) => id !== policy.id),
                          )
                        }
                        className="h-4 w-4"
                      />
                      <span className="truncate">{policy.name || policy.id}</span>
                    </label>
                  ))}
              </div>
            )}
          </div>

          {error && (
            <div className="rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-3 py-2 text-xs text-(--portal-standard-danger-text)">
              {error}
            </div>
          )}

          {warning && (
            <div className="rounded border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-3 py-2 text-xs text-(--portal-standard-warning-text)">
              {warning}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-(--portal-standard-border) px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded border border-(--portal-standard-border) px-3 py-1.5 text-sm hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
          >
            {warning ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting || !groupId || enabledCount === 0}
            className="rounded bg-(--portal-standard-action) px-3 py-1.5 text-sm font-medium text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
          >
            {submitting ? 'Creating…' : 'Create rule set'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
