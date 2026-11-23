'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { z } from 'zod'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { useToast } from '@/app/components/Toast'
import { getClientCsrfToken } from '@/lib/clientCsrf'
import { hasPermissionForSession } from '@/lib/rbac'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'

const settingsSchema = z.record(z.string(), z.unknown())
const responseSchema = z.union([
  z.object({ objectResult: z.array(settingsSchema) }),
  z.object({ value: z.array(settingsSchema) }),
])

function editableSettings(settings: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(settings)
    .filter(([key]) => key !== 'tenantId' && key !== 'id' && !key.startsWith('@odata')))
}

interface EnvironmentManagementSettingsEditorProps {
  environmentId: string
  onBusyChange: (busy: boolean) => void
}

interface SettingRow {
  id: string
  key: string
  value: string
}

const SETTING_COLUMNS: DataTableColumn<SettingRow>[] = [
  { key: 'key', header: 'Setting', rowHeader: true, className: 'font-mono break-all', cell: (row) => row.key },
  { key: 'value', header: 'Value', className: 'break-all', cell: (row) => row.value },
]

interface PendingSettingsChange {
  method: 'POST' | 'PATCH'
  body: Record<string, unknown>
}

interface SettingsMutation {
  controller: AbortController
  dispatched: boolean
  settled: boolean
  notified: boolean
}

export default function EnvironmentManagementSettingsEditor({
  environmentId,
  onBusyChange,
}: EnvironmentManagementSettingsEditorProps) {
  const { data: session } = useSession()
  const canWrite = !!session && hasPermissionForSession(session, 'portal.write')
  const { showToast } = useToast()
  const editorId = useId()
  const editor = useRef<HTMLTextAreaElement | null>(null)
  const alive = useRef(false)
  const busy = useRef(false)
  const request = useRef<AbortController | null>(null)
  const mutation = useRef<SettingsMutation | null>(null)
  const [pending, setPending] = useState<PendingSettingsChange | null>(null)
  const [settings, setSettings] = useState<Record<string, unknown>[]>([])
  const [editorValue, setEditorValue] = useState('{}')
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const unsupported = /^Default-/i.test(environmentId)
  const interactionBusy = saving || pending !== null
  const apiUrl = `/api/power-platform/environment-management-settings?${new URLSearchParams({ environmentId })}`

  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setLoaded(false)
    setError(null)
    try {
      const response = await fetch(apiUrl, { signal: controller.signal, cache: 'no-store' })
      if (!response.ok) {
        throw new Error(response.status === 401
          ? 'Sign in again to view environment settings.'
          : response.status === 403
            ? 'You do not have access to these environment settings.'
            : `Unable to load environment settings (HTTP ${response.status}).`)
      }
      const parsed = responseSchema.safeParse(await response.json())
      if (!parsed.success) throw new Error('The settings response was not recognized. No settings were loaded.')
      if (!alive.current || controller.signal.aborted) return
      const rows = 'objectResult' in parsed.data ? parsed.data.objectResult : parsed.data.value
      setSettings(rows)
      setEditorValue(JSON.stringify(editableSettings(rows[0] ?? {}), null, 2))
      setMutationError(null)
      setLoaded(true)
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Unable to load environment settings.')
      }
    } finally {
      if (alive.current && !controller.signal.aborted) setLoading(false)
    }
  }, [apiUrl])

  useEffect(() => {
    alive.current = true
    if (!unsupported) void load()
    const invalidate = () => {
      alive.current = false
      request.current?.abort()
      const current = mutation.current
      current?.controller.abort()
      if (current?.dispatched && !current.settled && !current.notified) {
        current.notified = true
        showToast('warning',
          `The settings save for environment ${environmentId} was already sent. Its outcome is unknown; aborting the request cannot undo a server-side change. Review that environment before retrying.`,
          0)
      }
    }
    window.addEventListener(TENANT_SWITCH_STARTED, invalidate)
    return () => {
      invalidate()
      window.removeEventListener(TENANT_SWITCH_STARTED, invalidate)
    }
  }, [environmentId, load, showToast, unsupported])

  function prepareSave(method: 'POST' | 'PATCH') {
    if (busy.current) return
    setMutationError(null)
    setMessage(null)
    if (!canWrite || !loaded || unsupported) {
      setMutationError('Load a supported environment and obtain write access before saving.')
      return
    }
    let body: Record<string, unknown>
    try {
      const parsed = settingsSchema.safeParse(JSON.parse(editorValue))
      if (!parsed.success) throw new Error('Enter a JSON object, not an array or a scalar.')
      body = parsed.data
      if (Object.keys(body).some(key => key === 'tenantId' || key === 'id' || key.startsWith('@odata'))) {
        throw new Error('Do not include read-only identifiers or OData metadata in the settings payload.')
      }
    } catch (cause) {
      setMutationError(cause instanceof SyntaxError ? 'Editor content is not valid JSON.'
        : cause instanceof Error ? cause.message : 'Invalid settings payload.')
      return
    }

    // Lock before confirmation/CSRF acquisition so rapid activation cannot submit twice.
    busy.current = true
    onBusyChange(true)
    setPending({ method, body })
  }

  function cancelSave() {
    setPending(null)
    busy.current = false
    onBusyChange(false)
  }

  async function submitSave() {
    if (!pending || mutation.current || !alive.current) return
    const { method, body } = pending
    const current: SettingsMutation = {
      controller: new AbortController(), dispatched: false, settled: false, notified: false,
    }
    mutation.current = current
    setPending(null)
    setSaving(true)
    try {
      if (!canWrite) throw new Error('Your portal role no longer allows settings changes.')
      const csrf = await getClientCsrfToken()
      if (!alive.current || current.controller.signal.aborted) return
      if (!csrf) throw new Error('CSRF token missing. Refresh the page and try again.')
      current.dispatched = true
      const response = await fetch(apiUrl, {
        method,
        signal: current.controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify(body),
      })
      current.settled = true
      if (!alive.current) return
      if (!response.ok) {
        setLoaded(false)
        throw new Error(`Settings were not confirmed saved (HTTP ${response.status}). Reload settings before trying again.`)
      }
      setMessage(method === 'POST' ? 'Environment settings created.' : 'Environment settings updated.')
      // A failed follow-up read must not erase the confirmed write outcome.
      await load()
    } catch (cause) {
      if (alive.current) {
        setLoaded(false)
        setMutationError(current.dispatched && cause instanceof TypeError
          ? 'The save outcome is unknown. Reload settings before trying again.'
          : cause instanceof Error ? cause.message
          : 'The save outcome is unknown. Reload settings before trying again.')
      }
    } finally {
      if (mutation.current === current) mutation.current = null
      if (alive.current) {
        busy.current = false
        setSaving(false)
        onBusyChange(false)
      }
    }
  }

  if (unsupported) {
    return (
      <section aria-label="Environment management settings" className="portal-surface rounded-lg p-4">
        <h3 className="text-lg font-semibold">Environment management settings</h3>
        <p className="mt-2 text-sm">The Environment Management Settings API does not support the Default environment. Dataverse organization settings remain available below when reported.</p>
      </section>
    )
  }

  return (
    <section aria-label="Environment management settings" className="portal-surface min-w-0 space-y-4 rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">Environment management settings</h3>
        <button type="button" className="portal-btn portal-btn-secondary" disabled={loading || interactionBusy} onClick={() => void load()}>
          Reload settings
        </button>
      </div>
      {(loading || saving || message) && <p role="status">
        {loading ? 'Loading environment management settings...'
          : saving ? 'Settings submission in progress. Do not close this page.' : message}
      </p>}
      {error && <p role="alert">{error}</p>}
      {mutationError && <p role="alert">{mutationError}</p>}
      {loaded && !loading && (
        <>
          {settings.length === 0 ? <p>No environment management settings found.</p> : (
            <DataTable<SettingRow>
              caption="Current environment management settings"
              columns={SETTING_COLUMNS}
              rows={settings.flatMap((row, index) => Object.entries(editableSettings(row)).map(([key, value]) => ({
                id: `${index}-${key}`,
                key,
                value: typeof value === 'object' ? JSON.stringify(value) : String(value),
              })))}
              getRowKey={(row) => row.id}
            />
          )}
          <div>
            <label htmlFor={editorId} className="mb-2 block text-sm font-medium">Environment settings JSON payload</label>
            <p className="mb-2 text-sm">Edit the environment management fields to create or update. Dataverse organization fields below are read-only.</p>
            {!canWrite && <p className="mb-2 text-sm">Read-only: your portal role does not allow settings changes.</p>}
            <textarea ref={editor} id={editorId} className="portal-input min-h-52 w-full font-mono text-sm"
              value={editorValue} onChange={event => setEditorValue(event.target.value)}
              readOnly={!canWrite || interactionBusy} spellCheck={false} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="portal-btn portal-btn-primary" disabled={!canWrite || interactionBusy}
              onClick={() => prepareSave('POST')}>Create Settings (POST)</button>
            <button type="button" className="portal-btn portal-btn-primary" disabled={!canWrite || interactionBusy}
              onClick={() => prepareSave('PATCH')}>Update Settings (PATCH)</button>
            <button type="button" className="portal-btn portal-btn-secondary" disabled={interactionBusy}
              onClick={() => setEditorValue(JSON.stringify(editableSettings(settings[0] ?? {}), null, 2))}>
              Reset from current
            </button>
          </div>
        </>
      )}
      <AlertDialog open={pending !== null} onOpenChange={open => { if (!open && pending) cancelSave() }}>
        <AlertDialogContent onCloseAutoFocus={event => {
          event.preventDefault()
          editor.current?.focus()
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.method === 'POST' ? 'Create environment settings?' : 'Update environment settings?'}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              Apply the reviewed JSON to environment {environmentId}. These settings can change environment behavior and access.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <button type="button" className="portal-btn portal-btn-primary" onClick={() => void submitSave()}>Apply settings</button>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
