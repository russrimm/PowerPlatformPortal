'use client'

import { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

type EntityDefinitionResponse = {
  logicalName: string
  schemaName: string | null
  displayName: string | null
  displayCollectionName: string | null
  description: string | null
  entity: unknown
}

const ENTITY_DOC_FALLBACKS: Record<string, { description: string; url: string }> = {
  organization: {
    description:
      'Top level of the Microsoft Dynamics 365 business hierarchy. The organization can be a specific business, holding company, or corporation.',
    url: 'https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/organization',
  },
}

type Renderable = null | boolean | number | string | Record<string, unknown> | unknown[]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function formatScalar(value: null | boolean | number | string) {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NaN'
  return value
}

function summarizeValue(value: unknown) {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NaN'
  if (typeof value === 'string') return value.length > 40 ? `String(${value.length})` : 'String'
  if (Array.isArray(value)) return `Array(${value.length})`
  if (isPlainObject(value)) return `Object(${Object.keys(value).length} keys)`
  return 'Value'
}

function ValueNode({ value, depth }: { value: unknown; depth: number }) {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return <span className="break-words">{formatScalar(value)}</span>
  }

  if (Array.isArray(value)) {
    return (
      <details className="group">
        <summary className="cursor-pointer text-(--portal-standard-text)">
          <span className="text-sm">Array({value.length})</span>
          <span className="ml-2 text-xs text-(--portal-standard-muted) group-open:hidden">(expand)</span>
        </summary>
        <div className="mt-2 space-y-2">
          <ol className="list-decimal pl-5 space-y-1 text-xs text-(--portal-standard-text)">
            {value.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                <ValueNode value={item} depth={depth + 1} />
              </li>
            ))}
          </ol>
        </div>
      </details>
    )
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value)

    return (
      <details className="group">
        <summary className="cursor-pointer text-(--portal-standard-text)">
          <span className="text-sm">Object({entries.length} keys)</span>
          <span className="ml-2 text-xs text-(--portal-standard-muted) group-open:hidden">(expand)</span>
        </summary>
        <div className="mt-2">
          <dl className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {entries.map(([k, v]) => (
              <div key={k} className="rounded border border-(--portal-standard-border) p-2">
                <dt className="text-[11px] font-semibold text-(--portal-standard-text) break-all tracking-wide">
                  {k}
                </dt>
                <dd className="text-xs text-(--portal-standard-text) mt-1">
                  <ValueNode value={v} depth={depth + 1} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </details>
    )
  }

  return <span className="text-(--portal-standard-muted)">(unrenderable)</span>
}

type ChangeableBoolean = {
  key: string
  value: boolean
}

function extractTopLevelChangeableBooleans(entity: unknown): ChangeableBoolean[] {
  if (!isPlainObject(entity)) return []
  const out: ChangeableBoolean[] = []

  for (const [key, val] of Object.entries(entity)) {
    if (!isPlainObject(val)) continue
    const canBeChanged = (val as any).CanBeChanged
    const v = (val as any).Value
    if (canBeChanged === true && typeof v === 'boolean') {
      out.push({ key, value: v })
    }
  }

  out.sort((a, b) => a.key.localeCompare(b.key))
  return out
}

function groupChangeableKeys(items: ChangeableBoolean[]) {
  const groups: Record<string, ChangeableBoolean[]> = {}
  for (const item of items) {
    const key = item.key
    const group = key.startsWith('Is')
      ? 'Is*'
      : key.startsWith('Can')
        ? 'Can*'
        : key.startsWith('Has')
          ? 'Has*'
          : key.startsWith('Allow')
            ? 'Allow*'
            : 'Other'
    ;(groups[group] ??= []).push(item)
  }

  for (const v of Object.values(groups)) {
    v.sort((a, b) => a.key.localeCompare(b.key))
  }

  const orderedKeys = ['Is*', 'Can*', 'Has*', 'Allow*', 'Other'].filter((k) => groups[k]?.length)
  return orderedKeys.map((k) => ({ group: k, items: groups[k] }))
}

function SliderSwitch({
  checked,
  disabled,
  onChange,
  id,
  ariaLabel,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
  id?: string
  ariaLabel?: string
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onChange(!checked)
        }
      }}
      className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ${
        checked
          ? 'bg-(--portal-standard-action) border-(--portal-standard-info-text)'
          : 'bg-(--portal-standard-border)/50 border-(--portal-standard-border)'
      } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white dark:bg-gray-100 transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  )
}

interface EntityDefinitionModalProps {
  open: boolean
  instanceUrl: string | null | undefined
  logicalName: string | null | undefined
  title?: string
  onClose: () => void
}

export default function EntityDefinitionModal({
  open,
  instanceUrl,
  logicalName,
  title = 'Entity Definition',
  onClose,
}: EntityDefinitionModalProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>('')
  const [data, setData] = useState<EntityDefinitionResponse | null>(null)
  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set())
  const [saveError, setSaveError] = useState<string>('')
  const [showAdvancedUpdate, setShowAdvancedUpdate] = useState(false)
  const [updatePayload, setUpdatePayload] = useState('')
  const [updatePublish, setUpdatePublish] = useState(true)
  const [updateLoading, setUpdateLoading] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [updateSuccess, setUpdateSuccess] = useState('')

  const canLoad = Boolean(open && instanceUrl && logicalName)

  const docFallback = (logicalName ? ENTITY_DOC_FALLBACKS[logicalName.toLowerCase()] : undefined) ?? undefined
  const effectiveDescription = data?.description ?? docFallback?.description ?? null
  const descriptionSource: 'dataverse' | 'docs' | 'none' = data?.description
    ? 'dataverse'
    : docFallback?.description
      ? 'docs'
      : 'none'

  const requestUrl = useMemo(() => {
    if (!instanceUrl || !logicalName) return null
    return `/api/power-platform/dataverse/entity-definition?instanceUrl=${encodeURIComponent(instanceUrl)}&logicalName=${encodeURIComponent(logicalName)}`
  }, [instanceUrl, logicalName])

  const changeableBooleans = useMemo(() => extractTopLevelChangeableBooleans(data?.entity), [data?.entity])
  const groupedChangeableBooleans = useMemo(() => groupChangeableKeys(changeableBooleans), [changeableBooleans])

  const updateManagedProperty = async (key: string, nextValue: boolean) => {
    if (!instanceUrl || !logicalName) return

    setSaveError('')
    setSavingKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })

    // Optimistic update (top-level only)
    setData((prev) => {
      if (!prev || !isPlainObject(prev.entity)) return prev
      const entity = { ...(prev.entity as Record<string, unknown>) }
      const prop = entity[key]
      if (isPlainObject(prop)) {
        entity[key] = { ...(prop as Record<string, unknown>), Value: nextValue }
      }
      return { ...prev, entity }
    })

    try {
      const res = await fetch('/api/power-platform/dataverse/entity-definition', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          logicalName,
          managedProperties: { [key]: nextValue },
        }),
      })

      const json = (await res.json().catch(() => null)) as any
      if (!res.ok) {
        throw new Error(json?.error || `Failed to update (${res.status})`)
      }

      // Prefer server representation if returned
      if (json?.entity) {
        setData((prev) => (prev ? { ...prev, entity: json.entity } : prev))
      }
    } catch (e: any) {
      setSaveError(e?.message || 'Failed to update setting')

      // Re-fetch to get back into a known-good state
      if (requestUrl) {
        try {
          const res = await fetch(requestUrl)
          const fresh = (await res.json().catch(() => null)) as any
          if (res.ok && fresh) setData(fresh as EntityDefinitionResponse)
        } catch {
          // ignore
        }
      }
    } finally {
      setSavingKeys((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }

  const handleAdvancedUpdate = async () => {
    if (!instanceUrl || !logicalName) return
    setUpdateError('')
    setUpdateSuccess('')

    let payload: unknown
    try {
      payload = updatePayload ? JSON.parse(updatePayload) : null
    } catch {
      setUpdateError('Invalid JSON payload')
      return
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      setUpdateError('Payload must be a JSON object')
      return
    }

    setUpdateLoading(true)
    try {
      const res = await fetch('/api/power-platform/dataverse/entity-definition', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          logicalName,
          data: payload,
          publish: updatePublish,
        }),
      })

      const json = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error(json?.error || 'Failed to update table definition')
      }

      setUpdateSuccess('Table updated successfully')
      setUpdatePayload('')

      if (requestUrl) {
        const fresh = await fetch(requestUrl)
        const body = await fresh.json().catch(() => null)
        if (fresh.ok && body) setData(body as EntityDefinitionResponse)
      }
    } catch (e: any) {
      setUpdateError(e?.message || 'Failed to update table definition')
    } finally {
      setUpdateLoading(false)
    }
  }

  useEffect(() => {
    if (!open) {
      setLoading(false)
      setError('')
      setData(null)
      return
    }

    if (!canLoad || !requestUrl) {
      setError(!instanceUrl ? 'Missing instanceUrl' : !logicalName ? 'Missing logicalName' : 'Missing required parameters')
      return
    }

    let cancelled = false

    ;(async () => {
      try {
        setLoading(true)
        setError('')

        const res = await fetch(requestUrl)
        const json = (await res.json().catch(() => null)) as any

        if (!res.ok) {
          const msg = json?.error || `Failed to load entity definition (${res.status})`
          throw new Error(msg)
        }

        if (!cancelled) {
          setData(json as EntityDefinitionResponse)
          setLoading(false)
        }
      } catch (e: any) {
        if (!cancelled) {
          setError(e?.message || 'Failed to load entity definition')
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [open, canLoad, requestUrl, instanceUrl, logicalName])

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="w-full max-w-5xl h-[85vh] flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <div className="min-w-0">
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text) truncate">
              {title}
            </DialogTitle>
            <DialogDescription className="text-xs text-(--portal-standard-muted) truncate">
              {logicalName ? `Logical name: ${logicalName}` : ''}
            </DialogDescription>
          </div>
          <button type="button" className="px-2 py-1 text-sm rounded border" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>

        <div className="p-4 flex-1 overflow-y-auto">
          {loading ? (
            <div className="text-sm text-(--portal-standard-muted)">Loading entity definition…</div>
          ) : error ? (
            <div className="p-3 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-sm text-(--portal-standard-danger-text)">
              {error}
            </div>
          ) : data ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded border border-(--portal-standard-border) p-3">
                  <div className="text-xs font-medium text-(--portal-standard-muted)">Display Name</div>
                  <div className="text-sm text-(--portal-standard-text) break-words">{data.displayName ?? '-'}</div>
                </div>
                <div className="rounded border border-(--portal-standard-border) p-3">
                  <div className="text-xs font-medium text-(--portal-standard-muted)">Collection Name</div>
                  <div className="text-sm text-(--portal-standard-text) break-words">{data.displayCollectionName ?? '-'}</div>
                </div>
                <div className="rounded border border-(--portal-standard-border) p-3">
                  <div className="text-xs font-medium text-(--portal-standard-muted)">Schema Name</div>
                  <div className="text-sm text-(--portal-standard-text) break-words">{data.schemaName ?? '-'}</div>
                </div>
                <div className="rounded border border-(--portal-standard-border) p-3">
                  <div className="text-xs font-medium text-(--portal-standard-muted)">Description</div>
                  <div className="text-sm text-(--portal-standard-text) break-words">
                    {effectiveDescription ?? '-'}
                  </div>
                  {descriptionSource === 'docs' && docFallback?.url ? (
                    <div className="mt-1 text-xs text-(--portal-standard-muted)">
                      Source:{' '}
                      <a
                        href={docFallback.url}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2"
                      >
                        Microsoft Learn
                      </a>
                    </div>
                  ) : null}
                </div>
              </div>

              {changeableBooleans.length > 0 ? (
                <div className="rounded border border-(--portal-standard-border)">
                  <div className="px-3 py-2 border-b border-(--portal-standard-border) text-xs font-medium text-(--portal-standard-muted)">
                    Changeable settings
                  </div>
                  <div className="p-3 bg-(--portal-standard-panel)">
                    {saveError ? (
                      <div className="mb-3 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                        {saveError}
                      </div>
                    ) : null}

                    <div className="space-y-4">
                      {groupedChangeableBooleans.map((group) => (
                        <div key={group.group} className="space-y-2">
                          <div className="text-[11px] font-semibold text-(--portal-standard-text) tracking-wide">
                            {group.group}
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {group.items.map((item) => {
                              const busy = savingKeys.has(item.key)
                              return (
                                <div key={item.key} className="rounded border border-(--portal-standard-border) p-3">
                                  <div className="flex items-center justify-between gap-3">
                                    <div className="min-w-0">
                                      <div className="text-[11px] font-semibold text-(--portal-standard-text) break-all tracking-wide">
                                        {item.key}
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-2 text-xs text-(--portal-standard-text)">
                                      <span className={item.value ? 'text-(--portal-standard-muted)' : 'font-semibold'}>false</span>
                                      <SliderSwitch
                                        checked={item.value}
                                        disabled={busy}
                                        onChange={(next) => void updateManagedProperty(item.key, next)}
                                        ariaLabel={`Toggle ${item.key}`}
                                      />
                                      <span className={item.value ? 'font-semibold' : 'text-(--portal-standard-muted)'}>true</span>
                                      {busy ? <span className="text-(--portal-standard-muted)">Saving…</span> : null}
                                    </div>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="rounded border border-(--portal-standard-border)">
                <div className="px-3 py-2 border-b border-(--portal-standard-border) text-xs font-medium text-(--portal-standard-muted) flex items-center justify-between">
                  <span>Advanced table update</span>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedUpdate((prev) => !prev)}
                    className="text-xs text-(--portal-standard-info-text)"
                  >
                    {showAdvancedUpdate ? 'Hide' : 'Show'}
                  </button>
                </div>
                {showAdvancedUpdate ? (
                  <div className="p-3 space-y-2">
                    <div className="text-xs text-(--portal-standard-muted)">
                      Send a raw EntityDefinition PATCH payload. Use Microsoft Learn for valid properties.
                    </div>
                    <textarea
                      aria-label="Advanced table update payload"
                      value={updatePayload}
                      onChange={(e) => setUpdatePayload(e.target.value)}
                      rows={6}
                      className="w-full px-3 py-2 text-xs font-mono border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text)"
                      placeholder='{"DisplayName":{"LocalizedLabels":[{"Label":"Updated Table","LanguageCode":1033}]}}'
                    />
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                        <input
                          type="checkbox"
                          checked={updatePublish}
                          onChange={(e) => setUpdatePublish(e.target.checked)}
                          className="rounded border-(--portal-standard-border)"
                        />
                        Publish after update
                      </label>
                      <button
                        type="button"
                        onClick={handleAdvancedUpdate}
                        disabled={updateLoading}
                        className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-60"
                      >
                        {updateLoading ? 'Updating...' : 'Update Table'}
                      </button>
                    </div>
                    {updateError ? (
                      <div className="text-xs text-(--portal-standard-danger-text)">{updateError}</div>
                    ) : null}
                    {updateSuccess ? (
                      <div className="text-xs text-(--portal-standard-success-text)">{updateSuccess}</div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="rounded border border-(--portal-standard-border)">
                <div className="px-3 py-2 border-b border-(--portal-standard-border) text-xs font-medium text-(--portal-standard-muted)">
                  EntityDefinition (key/value view)
                </div>
                <div className="p-3 text-xs bg-(--portal-standard-surface)">
                  {isPlainObject(data.entity) ? (
                    <div className="space-y-2">
                      {Object.entries(data.entity)
                        .filter(([k]) => k !== '@odata.context')
                        .sort(([a], [b]) => a.localeCompare(b))
                        .map(([k, v]) => (
                          <details key={k} className="group rounded border border-(--portal-standard-border) bg-white/70 dark:bg-(--portal-standard-panel)/40">
                            <summary className="cursor-pointer px-3 py-2 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="text-[11px] font-semibold text-(--portal-standard-text) break-all tracking-wide">
                                  {k}
                                </div>
                              </div>
                              <div className="shrink-0 text-[11px] text-(--portal-standard-muted)">
                                {summarizeValue(v)}
                              </div>
                            </summary>
                            <div className="px-3 pb-3">
                              <ValueNode value={v} depth={1} />
                            </div>
                          </details>
                        ))}
                    </div>
                  ) : (
                    <ValueNode value={data.entity as Renderable} depth={0} />
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-sm text-(--portal-standard-muted)">No data.</div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
