'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import DateTime from '@/app/components/DateTime'
import { buildEntitySetLookupParams } from '@/lib/dataverse/auditQuery'
import AttributeChangeTable from './AttributeChangeTable'

type Dict = Record<string, unknown>

interface HistoryItem extends Dict {
  '@odata.type'?: string
  AuditRecord?: Dict
  OldValue?: Dict
  NewValue?: Dict
}

interface Props {
  instanceUrl: string
  /** Table logical name, for example `account`. */
  table: string
  recordId: string
  onClose: () => void
}

const PAGE_SIZE = 25
const FORMATTED = '@OData.Community.Display.V1.FormattedValue'

function label(record: Dict | undefined, key: string): string {
  if (!record) return ''
  const formatted = record[`${key}${FORMATTED}`]
  if (typeof formatted === 'string' && formatted) return formatted
  const raw = record[key]
  return raw === null || raw === undefined ? '' : String(raw)
}

export default function AuditRecordHistoryDialog({ instanceUrl, table, recordId, onClose }: Props) {
  const [items, setItems] = useState<HistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [moreRecords, setMoreRecords] = useState(false)
  const [total, setTotal] = useState<number | null>(null)
  const state = useRef<{ entitySet: string | null; page: number; cookie: string | null; controller: AbortController | null }>({
    entitySet: null,
    page: 0,
    cookie: null,
    controller: null,
  })

  const loadPage = useCallback(async () => {
    state.current.controller?.abort()
    const controller = new AbortController()
    state.current.controller = controller
    setLoading(true)
    setError(null)
    try {
      if (!state.current.entitySet) {
        const lookup = await fetch(`/api/power-platform/dataverse/query?${buildEntitySetLookupParams(instanceUrl, table)}`, {
          signal: controller.signal,
        })
        const lookupJson = await lookup.json()
        if (!lookup.ok) throw new Error(lookupJson.hint || lookupJson.error || `HTTP ${lookup.status}`)
        const entitySet = lookupJson?.value?.[0]?.EntitySetName
        if (typeof entitySet !== 'string' || !entitySet) throw new Error(`Table "${table}" was not found in this environment.`)
        state.current.entitySet = entitySet
      }
      const nextPage = state.current.page + 1
      const params = new URLSearchParams({
        instanceUrl,
        entitySet: state.current.entitySet,
        recordId,
        top: String(PAGE_SIZE),
        pageNumber: String(nextPage),
      })
      if (state.current.cookie) params.set('pagingCookie', state.current.cookie)
      const res = await fetch(`/api/power-platform/dataverse/audit-record-history?${params}`, { signal: controller.signal })
      const json = await res.json()
      if (!res.ok) throw new Error(json.hint || json.error || `HTTP ${res.status}`)
      state.current.page = nextPage
      state.current.cookie = json.nextPagingCookie ?? null
      setItems((prev) => [...prev, ...(Array.isArray(json.auditDetails) ? json.auditDetails : [])])
      setMoreRecords(Boolean(json.moreRecords) && Boolean(json.nextPagingCookie))
      setTotal(typeof json.totalRecordCount === 'number' && json.totalRecordCount >= 0 ? json.totalRecordCount : null)
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Failed to load record history')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [instanceUrl, table, recordId])

  useEffect(() => {
    const current = state.current
    current.entitySet = null
    current.page = 0
    current.cookie = null
    setItems([])
    setMoreRecords(false)
    void loadPage()
    return () => current.controller?.abort()
  }, [loadPage])

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="portal-card border rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-[color:var(--portal-standard-border)] bg-[color:var(--portal-standard-surface)]">
          <div>
            <DialogTitle className="text-base font-semibold text-[color:var(--portal-standard-text)]">Record change history</DialogTitle>
            <p className="text-xs portal-standard-muted font-mono">{table} · {recordId}</p>
          </div>
          <button type="button" onClick={onClose} className="portal-btn portal-btn-ghost portal-btn-icon portal-btn-sm" aria-label="Close">x</button>
        </div>
        <div className="flex-1 overflow-auto p-5 space-y-4">
          {error && (
            <div role="alert" className="bg-[color:var(--portal-standard-danger-bg)] border border-[color:var(--portal-standard-danger-text)] text-[color:var(--portal-standard-danger-text)] px-4 py-2 rounded text-sm">
              {error}
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <p className="text-sm portal-standard-muted">No audited data changes were found for this record. Auditing may be off for this table, or the record has no tracked changes.</p>
          )}
          {items.map((item, idx) => {
            const record = item.AuditRecord
            const action = label(record, 'action') || 'Change'
            const user = label(record, '_userid_value') || 'Unknown user'
            const createdOn = typeof record?.createdon === 'string' ? record.createdon : undefined
            return (
              <section key={String(record?.auditid ?? idx)} aria-label={`${action} by ${user}`} className="rounded-lg border border-[color:var(--portal-standard-border)]">
                <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 bg-[color:var(--portal-standard-surface)] rounded-t-lg text-sm">
                  <span className="font-medium text-[color:var(--portal-standard-text)]">{action}</span>
                  <span className="portal-standard-muted">{user}</span>
                  <span className="text-xs portal-standard-muted"><DateTime value={createdOn} fallback="—" /></span>
                </header>
                <div className="p-3">
                  <AttributeChangeTable detail={item} />
                </div>
              </section>
            )
          })}
          {loading && (
            <div role="status" className="flex items-center gap-2 text-sm portal-standard-muted">
              <span className="inline-block w-4 h-4 border-2 border-[color:var(--portal-standard-action)] border-t-transparent rounded-full animate-spin" />
              Loading history...
            </div>
          )}
        </div>
        {(moreRecords || items.length > 0) && (
          <div className="flex-shrink-0 border-t border-[color:var(--portal-standard-border)] bg-[color:var(--portal-standard-surface)] px-5 py-3 flex items-center justify-between gap-4">
            <span className="text-xs portal-standard-muted">
              {items.length}{total !== null ? ` of ${total}` : ''} changes loaded
            </span>
            {moreRecords && (
              <button
                type="button"
                onClick={() => void loadPage()}
                disabled={loading}
                className="portal-btn portal-btn-primary"
              >
                Load older changes
              </button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
