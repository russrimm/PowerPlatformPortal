'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { signIn } from 'next-auth/react'

import PageHeader from '@/app/components/PageHeader'

type Category = 'copilot' | 'modelData' | 'powerAutomate' | 'powerApps' | 'governance'

interface ProjectedSetting {
  path: string
  label: string
  description: string
  category: Category
  type: 'boolean'
  defaultValue: boolean
  enabledMeansDisabled: boolean
  value: boolean
  isDefault: boolean
}

interface Payload {
  settings?: ProjectedSetting[]
  retrievedAt?: string
  appliedAt?: string
  confirmationFailed?: boolean
  unconfirmedPaths?: string[]
}

interface ReauthPayload {
  error?: string
  reason?: string
  requiredScopes?: string[]
}

const CATEGORY_LABELS: Record<Category, string> = {
  copilot: 'Power Apps Copilot',
  powerAutomate: 'Power Automate Copilot',
  powerApps: 'AI app generation',
  modelData: 'Model data sharing',
  governance: 'Managed environments',
}

const CATEGORY_ORDER: Category[] = ['copilot', 'powerAutomate', 'powerApps', 'modelData', 'governance']

type Notice = { tone: 'success' | 'warning'; message: string }

/** Prefer the API's safe `error` text; fall back to the HTTP status. */
async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown }
    if (typeof body.error === 'string' && body.error) return body.error
  } catch {
    /* non-JSON error body */
  }
  return `${fallback} (HTTP ${res.status})`
}

export default function CopilotGovernancePanel() {
  const [data, setData] = useState<ProjectedSetting[]>([])
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [retrievedAt, setRetrievedAt] = useState<string | null>(null)

  const redirectToConsent = useCallback(async (requiredScopes: string[]) => {
    const scope = requiredScopes.length > 0 ? requiredScopes.join(' ') : 'https://service.powerapps.com/.default'
    await signIn('azure-ad', { callbackUrl: window.location.href }, { scope })
  }, [])

  const handleReauth = useCallback(
    async (res: Response) => {
      let payload: ReauthPayload | null = null
      try {
        payload = (await res.json()) as ReauthPayload
      } catch {
        payload = null
      }

      if (payload?.error === 'reauth_required') {
        await redirectToConsent(payload.requiredScopes ?? [])
        return true
      }

      return false
    },
    [redirectToConsent]
  )

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/power-platform/governance/copilot-settings', { cache: 'no-store' })
      if (!res.ok) {
        if (res.status === 401 && (await handleReauth(res.clone()))) return
        throw new Error(await readApiError(res, 'Unable to read tenant settings'))
      }
      const payload = (await res.json()) as Payload
      setData(payload.settings ?? [])
      setRetrievedAt(payload.retrievedAt ?? null)
      setPending({})
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Copilot governance settings')
    } finally {
      setLoading(false)
    }
  }, [handleReauth])

  useEffect(() => {
    void load()
  }, [load])

  const dirty = useMemo(() => Object.keys(pending).length > 0, [pending])

  const grouped = useMemo(() => {
    const buckets: Record<Category, ProjectedSetting[]> = {
      copilot: [],
      powerAutomate: [],
      powerApps: [],
      modelData: [],
      governance: [],
    }
    for (const s of data) buckets[s.category].push(s)
    return buckets
  }, [data])

  const handleToggle = (setting: ProjectedSetting) => {
    setNotice(null)
    setPending((prev) => {
      const next = { ...prev }
      const currentlyPending = setting.path in next ? next[setting.path] : setting.value
      const newValue = !currentlyPending
      if (newValue === setting.value) {
        delete next[setting.path]
      } else {
        next[setting.path] = newValue
      }
      return next
    })
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const updates = Object.entries(pending).map(([path, value]) => ({ path, value }))
      const res = await fetch('/api/power-platform/governance/copilot-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates }),
      })
      if (!res.ok) {
        if (res.status === 401 && (await handleReauth(res.clone()))) return
        throw new Error(await readApiError(res, 'Update failed'))
      }
      const payload = (await res.json()) as Payload
      const updatePaths = new Set(updates.map((update) => update.path))
      const unconfirmedPaths = (payload.unconfirmedPaths ?? (payload.confirmationFailed || !payload.settings ? updates.map((update) => update.path) : []))
        .filter((path) => updatePaths.has(path))
      const unconfirmedSet = new Set(unconfirmedPaths)
      const confirmedUpdates = updates.filter((update) => !unconfirmedSet.has(update.path))
      setPending((current) => {
        const next = { ...current }
        for (const update of confirmedUpdates) {
          if (next[update.path] === update.value) delete next[update.path]
        }
        return next
      })
      if (payload.confirmationFailed || !payload.settings) {
        setNotice({
          tone: 'warning',
          message: `Power Platform accepted ${updates.length} change request${updates.length === 1 ? '' : 's'}, but ${unconfirmedPaths.length} setting${unconfirmedPaths.length === 1 ? '' : 's'} could not be confirmed. Select Refresh to read the current tenant settings before applying again.`,
        })
        return
      }
      setData(payload.settings)
      setRetrievedAt(payload.retrievedAt ?? payload.appliedAt ?? null)
      if (unconfirmedPaths.length > 0) {
        setNotice({
          tone: 'warning',
          message: `Power Platform accepted ${updates.length} change request${updates.length === 1 ? '' : 's'}, but ${unconfirmedPaths.length} setting${unconfirmedPaths.length === 1 ? '' : 's'} could not be confirmed. Select Refresh to verify the current tenant settings before applying again.`,
        })
        return
      }
      setNotice({ tone: 'success', message: `Applied ${updates.length} change${updates.length === 1 ? '' : 's'}.` })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save changes')
    } finally {
      setSaving(false)
    }
  }

  const discard = () => {
    setPending({})
    setNotice(null)
  }

  if (loading && data.length === 0) {
    return (
      <div className="portal-card p-6 flex items-center gap-3 text-(--portal-standard-muted)">
        <ArrowPathIcon className="w-5 h-5 animate-spin" />
        Loading tenant Copilot governance settings…
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Power Platform"
        title="Copilot and AI tenant governance"
        description="Tenant-wide toggles for Power Platform Copilot and generative-AI features. Changes apply to every environment in this tenant."
        icon={SparklesIcon}
        accent="purple"
        className="mb-0"
        scope="Tenant (read from the Business Application Platform API)"
        updatedAt={retrievedAt}
        stale={Boolean(error && data.length > 0)}
        onRefresh={() => load()}
        refreshing={loading}
      />

      {error && (
        <div className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) px-4 py-3 text-sm flex items-start gap-2">
          <ExclamationTriangleIcon className="w-5 h-5 mt-0.5 shrink-0" />
          <div className="break-words">{error}</div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className={`rounded-md border px-4 py-3 text-sm flex items-start gap-2 ${
            notice.tone === 'warning'
              ? 'border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
              : 'border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
          }`}
        >
          {notice.tone === 'warning' ? (
            <ExclamationTriangleIcon className="w-5 h-5 mt-0.5 shrink-0" />
          ) : (
            <CheckCircleIcon className="w-5 h-5 mt-0.5 shrink-0" />
          )}
          <div>{notice.message}</div>
        </div>
      )}

      {CATEGORY_ORDER.map((cat) => {
        const items = grouped[cat]
        if (items.length === 0) return null
        return (
          <section key={cat} className="portal-card p-5">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-3">
              {CATEGORY_LABELS[cat]}
            </h2>
            <ul className="divide-y divide-(--portal-standard-border)">
              {items.map((s) => {
                const effective = s.path in pending ? pending[s.path] : s.value
                const isPending = s.path in pending
                return (
                  <li key={s.path} className="py-3 flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-(--portal-standard-text) dark:text-white">
                          {s.label}
                        </span>
                        {s.isDefault && (
                          <span className="text-[10px] uppercase tracking-wide text-(--portal-standard-muted) border border-(--portal-standard-border) rounded px-1.5 py-0.5">
                            Default
                          </span>
                        )}
                        {isPending && (
                          <span className="text-[10px] uppercase tracking-wide text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30 rounded px-1.5 py-0.5">
                            Pending
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-(--portal-standard-muted) mt-1">
                        {s.description}
                      </p>
                      <p className="mt-1 text-[11px] text-(--portal-standard-muted) font-mono break-all">
                        {s.path}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggle(s)}
                      role="switch"
                      aria-checked={effective}
                      aria-label={s.label}
                      disabled={saving}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-(--portal-standard-focus) dark:focus:ring-offset-slate-900 ${
                        effective ? 'bg-(--portal-standard-action)' : 'bg-(--portal-standard-border)/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          effective ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}

      {dirty && (
        <div className="sticky bottom-4 portal-card p-3 flex items-center justify-between gap-3 shadow-lg border border-(--portal-standard-warning-text)/30">
          <div className="text-sm text-(--portal-standard-text)">
            {Object.keys(pending).length} unsaved change{Object.keys(pending).length === 1 ? '' : 's'}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={discard}
              disabled={saving}
              className="portal-btn portal-btn-secondary portal-btn-sm"
            >
              Discard
            </button>
            <button
              onClick={() => void save()}
              disabled={saving}
              className="portal-btn portal-btn-primary portal-btn-sm"
            >
              {saving && <ArrowPathIcon className="w-4 h-4 animate-spin" />}
              Apply to tenant
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
