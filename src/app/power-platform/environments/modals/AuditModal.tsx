'use client'

import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import DateTime from '@/app/components/DateTime'
import {
  AUDIT_PAGE_SIZE,
  buildAuditQueryParams,
  hasActiveAuditFilters,
  validateAuditFilters,
  type AuditQueryFilters,
} from '@/lib/dataverse/auditQuery'
import { buildCsv, mapWithConcurrency, summarizeAuditDetail } from '@/lib/dataverse/auditExport'
import AttributeChangeTable from './audit/AttributeChangeTable'
import AuditFiltersPanel, { EMPTY_AUDIT_DRAFT, type AuditFilterDraft } from './audit/AuditFiltersPanel'
import AuditRecordHistoryDialog from './audit/AuditRecordHistoryDialog'

// ─── Types ───────────────────────────────────────────────────────────────────

// Dataverse audit EntityType schema per Microsoft docs:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/retrieve-audit-data?tabs=webapi
// Note: attributemask is intentionally excluded ("Don't use this data" per docs)
interface AuditRecord {
  auditid?: string
  createdon?: string
  action?: string | number    // label = "Event"
  operation?: string | number // label = "Operation"; 1=Create,2=Update,3=Delete,4=Access
  objecttypecode?: string     // label = "Entity"
  _objectid_value?: string    // label = "Record"
  _userid_value?: string      // label = "Changed By"
  _callinguserid_value?: string // set when impersonation used; label = "Calling User"
  transactionid?: string      // groups audit records in a single logical operation
  useradditionalinfo?: string // supplemental info for certain access events
  userid?: { fullname?: string; domainname?: string }
  [key: string]: unknown      // OData annotation properties
}

// AuditDetail sub-types returned by RetrieveAuditDetails / RetrieveRecordChangeHistory
interface AttributeAuditDetail {
  '@odata.type': '#Microsoft.Dynamics.CRM.AttributeAuditDetail'
  OldValue?: Record<string, unknown>
  NewValue?: Record<string, unknown>
  DeletedAttributes?: { Count: number; Keys: string[]; Values: string[] }
  InvalidNewValueAttributes?: string[]
}
interface RelationshipAuditDetail {
  '@odata.type': '#Microsoft.Dynamics.CRM.RelationshipAuditDetail'
  RelationshipName?: string
  TargetRecords?: Array<{ Id?: string; LogicalName?: string; Name?: string }>
}
interface RolePrivilegeAuditDetail {
  '@odata.type': '#Microsoft.Dynamics.CRM.RolePrivilegeAuditDetail'
  OldRolePrivileges?: Array<{ PrivilegeId?: string; Depth?: string }>
  NewRolePrivileges?: Array<{ PrivilegeId?: string; Depth?: string }>
  InvalidNewPrivileges?: string[]
}
interface ShareAuditDetail {
  '@odata.type': '#Microsoft.Dynamics.CRM.ShareAuditDetail'
  Principal?: { Id?: string; LogicalName?: string; Name?: string }
  OldPrivileges?: string
  NewPrivileges?: string
}
interface UserAccessAuditDetail {
  '@odata.type': '#Microsoft.Dynamics.CRM.UserAccessAuditDetail'
  AccessTime?: string
  Interval?: string
}

type AuditDetail =
  | AttributeAuditDetail
  | RelationshipAuditDetail
  | RolePrivilegeAuditDetail
  | ShareAuditDetail
  | UserAccessAuditDetail
  | { '@odata.type'?: string; [key: string]: unknown }

interface AuditModalProps {
  isOpen: boolean
  onClose: () => void
  items: AuditRecord[]
  title: string
  loading: boolean
  error: string | null
  instanceUrl?: string | null
  nextToken?: string | null
}

// ─── Action / Operation maps ──────────────────────────────────────────────────

// All action codes from:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/audit#action-choicesoptions
const AUDIT_ACTIONS: Record<number, string> = {
  // Table row events
  1: 'Create', 2: 'Update', 3: 'Delete', 12: 'Merge', 13: 'Assign', 41: 'Set State',
  // Record sharing events
  14: 'Share', 48: 'Modify Share', 49: 'Unshare',
  // Many-to-many relationship events
  33: 'Associate Entities', 34: 'Disassociate Entities',
  53: 'Assign Role To Team', 54: 'Remove Role From Team',
  55: 'Assign Role To User', 56: 'Remove Role From User',
  // User access events (operation = 4)
  64: 'User Access via Web', 65: 'User Access via Web Services',
  112: 'User Access Audit Started', 113: 'User Access Audit Stopped',
  // Metadata change events
  100: 'Delete Entity', 101: 'Delete Attribute',
  102: 'Audit Change at Entity Level', 103: 'Audit Change at Attribute Level',
  104: 'Audit Change at Org Level',
  // Audit change events
  105: 'Entity Audit Started', 106: 'Attribute Audit Started', 107: 'Audit Enabled',
  108: 'Entity Audit Stopped', 109: 'Attribute Audit Stopped',
  110: 'Audit Disabled', 111: 'Audit Log Deletion',
  // Security role change events
  57: 'Add Privileges to Role', 58: 'Remove Privileges From Role', 59: 'Replace Privileges In Role',
}

const AUDIT_OPERATIONS: Record<number, string> = {
  1: 'Create', 2: 'Update', 3: 'Delete', 4: 'Access',
}

// Action category groupings for the filter toolbar
const ACTION_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'row', label: 'Table Row', actions: [1, 2, 3, 12, 13, 41] },
  { id: 'sharing', label: 'Record Sharing', actions: [14, 48, 49] },
  { id: 'relationship', label: 'Relationships', actions: [33, 34, 53, 54, 55, 56] },
  { id: 'useraccess', label: 'User Access', actions: [64, 65, 112, 113] },
  { id: 'metadata', label: 'Metadata', actions: [100, 101, 102, 103, 104] },
  { id: 'auditchange', label: 'Audit Settings', actions: [105, 106, 107, 108, 109, 110, 111] },
  { id: 'security', label: 'Security Roles', actions: [57, 58, 59] },
] as const
type CategoryId = (typeof ACTION_CATEGORIES)[number]['id']
type SortKey = 'createdon' | 'action' | 'entity' | 'user'

// Each detail row is a separate RetrieveAuditDetails call, so bound the fan-out and the total.
const EXPORT_DETAIL_CONCURRENCY = 4
const EXPORT_DETAILS_MAX = 500

// Data-change actions for which RetrieveRecordChangeHistory returns field-level history.
const RECORD_HISTORY_ACTIONS = new Set([1, 2, 3, 12, 13, 41])

// ─── Helper functions ─────────────────────────────────────────────────────────

function getAnnotation(record: AuditRecord, field: string): string | undefined {
  return record[`${field}@OData.Community.Display.V1.FormattedValue`] as string | undefined
}

function getActionNum(audit: AuditRecord): number | null {
  const v = audit.action
  if (!v) return null
  const n = typeof v === 'string' ? parseInt(v, 10) : v
  return isNaN(n) ? null : n
}

function getActionLabel(audit: AuditRecord): string {
  const n = getActionNum(audit)
  return getAnnotation(audit, 'action') || (n != null ? (AUDIT_ACTIONS[n] || `Action ${n}`) : '—')
}

function getOperationLabel(audit: AuditRecord): string {
  const formatted = getAnnotation(audit, 'operation')
  if (formatted) return formatted
  const v = audit.operation
  if (!v) return '—'
  const n = typeof v === 'string' ? parseInt(v, 10) : v
  return AUDIT_OPERATIONS[n] || `Op ${n}`
}

function getEntityLabel(audit: AuditRecord): string {
  return getAnnotation(audit, 'objecttypecode') || audit.objecttypecode || '—'
}

function getChangedByLabel(audit: AuditRecord): string {
  if (audit.userid?.fullname) return audit.userid.fullname
  if (audit.userid?.domainname) return audit.userid.domainname
  const fmt = getAnnotation(audit, '_userid_value')
  if (fmt) return fmt
  if (audit._userid_value) return `User ${audit._userid_value.substring(0, 8)}...`
  return '—'
}

function getCallingUserLabel(audit: AuditRecord): string | null {
  if (!audit._callinguserid_value) return null
  const fmt = getAnnotation(audit, '_callinguserid_value')
  return fmt || `User ${audit._callinguserid_value.substring(0, 8)}...`
}

// Badge color per action category
function actionCategoryBadge(n: number | null): string {
  if (n === null) return 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
  if ([1, 2, 3, 12, 13, 41].includes(n)) return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
  if ([14, 48, 49].includes(n)) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  if ([33, 34, 53, 54, 55, 56].includes(n)) return 'bg-portal-accent-teal-bg text-portal-accent-teal-fg'
  if ([64, 65, 112, 113].includes(n)) return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  if ([100, 101, 102, 103, 104].includes(n)) return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  if ([105, 106, 107, 108, 109, 110, 111].includes(n)) return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  if ([57, 58, 59].includes(n)) return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
  return 'bg-portal-accent-purple-bg text-portal-accent-purple-fg'
}

// ─── AuditDetail sub-renderers ────────────────────────────────────────────────

function RelationshipDetailView({ detail }: { detail: RelationshipAuditDetail }) {
  return (
    <div className="space-y-2">
      {detail.RelationshipName && (
        <p className="text-sm">
          <span className="font-medium text-(--portal-standard-muted)">Relationship: </span>
          <span className="font-mono text-xs bg-(--portal-standard-surface) px-1.5 py-0.5 rounded">{detail.RelationshipName}</span>
        </p>
      )}
      {detail.TargetRecords && detail.TargetRecords.length > 0 && (
        <div>
          <p className="text-sm font-medium text-(--portal-standard-muted) mb-1">Affected Records</p>
          <ul className="space-y-1">
            {detail.TargetRecords.map((r, i) => (
              <li key={i} className="text-sm bg-(--portal-standard-surface) rounded px-3 py-1.5 flex gap-3">
                <span className="font-mono text-xs text-(--portal-standard-muted)">{r.LogicalName}</span>
                <span className="text-(--portal-standard-text)">{r.Name || r.Id || '—'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function ShareDetailView({ detail }: { detail: ShareAuditDetail }) {
  return (
    <div className="space-y-2 text-sm">
      {detail.Principal && (
        <p>
          <span className="font-medium text-(--portal-standard-muted)">Principal: </span>
          {detail.Principal.Name || detail.Principal.Id}
          {detail.Principal.LogicalName ? ` (${detail.Principal.LogicalName})` : ''}
        </p>
      )}
      {detail.OldPrivileges != null && (
        <p><span className="font-medium text-(--portal-standard-muted)">Old Privileges: </span>{detail.OldPrivileges || 'None'}</p>
      )}
      {detail.NewPrivileges != null && (
        <p><span className="font-medium text-(--portal-standard-muted)">New Privileges: </span>{detail.NewPrivileges || 'None'}</p>
      )}
    </div>
  )
}

function RolePrivilegeDetailView({ detail }: { detail: RolePrivilegeAuditDetail }) {
  return (
    <div className="space-y-3 text-sm">
      {detail.NewRolePrivileges && detail.NewRolePrivileges.length > 0 && (
        <div>
          <p className="font-medium text-(--portal-standard-muted) mb-1">New Privileges</p>
          <ul className="space-y-0.5">
            {detail.NewRolePrivileges.map((p, i) => (
              <li key={i} className="font-mono text-xs text-(--portal-standard-text)">{p.PrivilegeId} (Depth: {p.Depth ?? '—'})</li>
            ))}
          </ul>
        </div>
      )}
      {detail.OldRolePrivileges && detail.OldRolePrivileges.length > 0 && (
        <div>
          <p className="font-medium text-(--portal-standard-muted) mb-1">Old Privileges</p>
          <ul className="space-y-0.5">
            {detail.OldRolePrivileges.map((p, i) => (
              <li key={i} className="font-mono text-xs text-(--portal-standard-text)">{p.PrivilegeId} (Depth: {p.Depth ?? '—'})</li>
            ))}
          </ul>
        </div>
      )}
      {detail.InvalidNewPrivileges && detail.InvalidNewPrivileges.length > 0 && (
        <div>
          <p className="font-medium text-(--portal-standard-danger-text) mb-1">Invalid New Privileges</p>
          <ul className="space-y-0.5">
            {detail.InvalidNewPrivileges.map((id, i) => (
              <li key={i} className="font-mono text-xs text-(--portal-standard-danger-text)">{id}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function UserAccessDetailView({ detail }: { detail: UserAccessAuditDetail }) {
  return (
    <div className="space-y-1 text-sm">
      {detail.AccessTime && (
        <p><span className="font-medium text-(--portal-standard-muted)">Access Time: </span><DateTime value={detail.AccessTime} /></p>
      )}
      {detail.Interval && (
        <p><span className="font-medium text-(--portal-standard-muted)">Interval: </span>{detail.Interval}</p>
      )}
    </div>
  )
}

function AuditDetailPanel({ detail, onClose }: { detail: AuditDetail; onClose: () => void }) {
  const type = (detail as Record<string, unknown>)['@odata.type'] as string | undefined || ''
  let title = 'Change Details'
  let content: React.ReactNode = (
    <pre className="text-xs overflow-auto max-h-64 bg-(--portal-standard-surface) p-3 rounded">
      {JSON.stringify(detail, null, 2)}
    </pre>
  )
  if (type.endsWith('AttributeAuditDetail')) {
    title = 'Field Changes (Old Values → New Values)'
    content = <AttributeChangeTable detail={detail as AttributeAuditDetail} />
  } else if (type.endsWith('RelationshipAuditDetail')) {
    title = 'Relationship Changes'
    content = <RelationshipDetailView detail={detail as RelationshipAuditDetail} />
  } else if (type.endsWith('ShareAuditDetail')) {
    title = 'Record Sharing Changes'
    content = <ShareDetailView detail={detail as ShareAuditDetail} />
  } else if (type.endsWith('RolePrivilegeAuditDetail')) {
    title = 'Security Role Privilege Changes'
    content = <RolePrivilegeDetailView detail={detail as RolePrivilegeAuditDetail} />
  } else if (type.endsWith('UserAccessAuditDetail')) {
    title = 'User Access Details'
    content = <UserAccessDetailView detail={detail as UserAccessAuditDetail} />
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-(--portal-standard-panel) rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
          <DialogTitle className="text-base font-semibold text-(--portal-standard-text)">{title}</DialogTitle>
          <button type="button" onClick={onClose} className="text-(--portal-standard-muted) hover:text-(--portal-standard-text) text-xl leading-none" aria-label="Close">x</button>
        </div>
        <div className="flex-1 overflow-auto p-5">{content}</div>
      </DialogContent>
    </Dialog>
  )
}

// ─── Main Modal ───────────────────────────────────────────────────────────────

export default function AuditModal({ isOpen, onClose, items, title, loading, error, instanceUrl, nextToken }: AuditModalProps) {
  const [category, setCategory] = useState<CategoryId>('all')
  const [searchText, setSearchText] = useState('')
  const [detailLoading, setDetailLoading] = useState<string | null>(null)
  const [detailPanel, setDetailPanel] = useState<AuditDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [allItems, setAllItems] = useState<AuditRecord[]>(items)
  const [pageNextToken, setPageNextToken] = useState<string | null>(nextToken ?? null)
  const [pageLoading, setPageLoading] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [draft, setDraft] = useState<AuditFilterDraft>(EMPTY_AUDIT_DRAFT)
  const [queryActive, setQueryActive] = useState(false)
  const [queryBusy, setQueryBusy] = useState(false)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' } | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [historyTarget, setHistoryTarget] = useState<{ table: string; recordId: string } | null>(null)
  // Bumped whenever the result set is replaced so late responses for an old query are ignored.
  const generation = useRef(0)
  const queryAbort = useRef<AbortController | null>(null)
  const exportAbort = useRef<AbortController | null>(null)

  // Sync from props when modal opens with fresh data
  useEffect(() => {
    generation.current++
    queryAbort.current?.abort()
    setAllItems(items)
    setPageNextToken(nextToken ?? null)
    setPageError(null)
    setDraft(EMPTY_AUDIT_DRAFT)
    setQueryActive(false)
    setQueryBusy(false)
    setQueryError(null)
    setSort(null)
    setCategory('all')
    setExportNotice(null)
  }, [items, nextToken])

  useEffect(() => () => {
    queryAbort.current?.abort()
    exportAbort.current?.abort()
  }, [])

  const draftFilters = useCallback((d: AuditFilterDraft): AuditQueryFilters => {
    const cat = ACTION_CATEGORIES.find(c => c.id === d.categoryId)
    return {
      from: d.from,
      to: d.to,
      table: d.table,
      userId: d.userId,
      actions: cat && 'actions' in cat ? [...cat.actions] : [],
    }
  }, [])

  const runQuery = useCallback(async (next: AuditFilterDraft) => {
    if (!instanceUrl) return
    const filters = draftFilters(next)
    const invalid = validateAuditFilters(filters)
    if (invalid) {
      setQueryError(invalid)
      return
    }
    queryAbort.current?.abort()
    const controller = new AbortController()
    queryAbort.current = controller
    const myGeneration = ++generation.current
    setQueryBusy(true)
    setQueryError(null)
    try {
      const res = await fetch(`/api/power-platform/dataverse/query?${buildAuditQueryParams(instanceUrl, filters)}`, { signal: controller.signal })
      const json = await res.json()
      if (myGeneration !== generation.current) return
      if (!res.ok) {
        setQueryError(json.requiresAuth ? 'Your session has expired. Sign in again, then retry.' : json.hint || json.error || `HTTP ${res.status}`)
        return
      }
      setAllItems(Array.isArray(json?.value) ? json.value : [])
      setPageNextToken(json?.next ?? null)
      setPageError(null)
      setQueryActive(hasActiveAuditFilters(filters))
      setCategory('all')
      setSearchText('')
    } catch (e: unknown) {
      if (myGeneration === generation.current && !controller.signal.aborted) {
        setQueryError(e instanceof Error ? e.message : 'Failed to query audit records')
      }
    } finally {
      if (myGeneration === generation.current) setQueryBusy(false)
    }
  }, [instanceUrl, draftFilters])

  const resetQuery = useCallback(() => {
    setDraft(EMPTY_AUDIT_DRAFT)
    void runQuery(EMPTY_AUDIT_DRAFT)
  }, [runQuery])

  const tableOptions = useMemo(() => {
    const names = new Set<string>()
    allItems.forEach(a => { if (typeof a.objecttypecode === 'string' && a.objecttypecode) names.add(a.objecttypecode) })
    return Array.from(names).sort()
  }, [allItems])

  const filteredItems = useMemo(() => {
    let result = allItems
    if (category !== 'all') {
      const cat = ACTION_CATEGORIES.find(c => c.id === category)
      if (cat && 'actions' in cat) {
        const allowed = new Set(cat.actions as unknown as number[])
        result = result.filter(a => { const n = getActionNum(a); return n !== null && allowed.has(n) })
      }
    }
    if (searchText.trim()) {
      const q = searchText.toLowerCase()
      result = result.filter(a =>
        getEntityLabel(a).toLowerCase().includes(q) ||
        getChangedByLabel(a).toLowerCase().includes(q) ||
        getActionLabel(a).toLowerCase().includes(q) ||
        getOperationLabel(a).toLowerCase().includes(q) ||
        (a._objectid_value || '').toLowerCase().includes(q) ||
        (a.auditid || '').toLowerCase().includes(q) ||
        (a.transactionid || '').toLowerCase().includes(q)
      )
    }
    return result
  }, [allItems, category, searchText])

  const sortedItems = useMemo(() => {
    if (!sort) return filteredItems
    const value = (a: AuditRecord): string | number => {
      switch (sort.key) {
        case 'createdon': return a.createdon ? Date.parse(a.createdon) || 0 : 0
        case 'action': return getActionLabel(a).toLowerCase()
        case 'entity': return getEntityLabel(a).toLowerCase()
        case 'user': return getChangedByLabel(a).toLowerCase()
      }
    }
    const factor = sort.dir === 'asc' ? 1 : -1
    return [...filteredItems].sort((x, y) => {
      const vx = value(x)
      const vy = value(y)
      return (typeof vx === 'number' && typeof vy === 'number' ? vx - vy : String(vx).localeCompare(String(vy))) * factor
    })
  }, [filteredItems, sort])

  const toggleSort = (key: SortKey) => {
    setSort(prev => !prev || prev.key !== key ? { key, dir: key === 'createdon' ? 'desc' : 'asc' } : prev.dir === 'asc' ? { key, dir: 'desc' } : null)
  }

  const fetchAuditDetail = useCallback(async (auditId: string, signal?: AbortSignal): Promise<AuditDetail> => {
    const params = new URLSearchParams({ instanceUrl: instanceUrl ?? '', auditId })
    const res = await fetch(`/api/power-platform/dataverse/audit-details?${params}`, { signal })
    const json = await res.json()
    if (!res.ok) throw new Error(json.hint || json.error || `HTTP ${res.status}`)
    return json.AuditDetail || json
  }, [instanceUrl])

  const loadDetail = useCallback(async (audit: AuditRecord) => {
    if (!instanceUrl || !audit.auditid) return
    setDetailLoading(audit.auditid)
    setDetailError(null)
    try {
      setDetailPanel(await fetchAuditDetail(audit.auditid))
    } catch (e: unknown) {
      setDetailError(e instanceof Error ? e.message : 'Unknown error')
      setDetailPanel(null)
    } finally {
      setDetailLoading(null)
    }
  }, [instanceUrl, fetchAuditDetail])

  const exportCsv = useCallback(async (includeDetails: boolean) => {
    const rows = sortedItems
    if (rows.length === 0 || exportBusy) return
    const controller = new AbortController()
    exportAbort.current = controller
    setExportBusy(true)
    setExportNotice(null)
    setExportProgress(null)
    try {
      let details: Awaited<ReturnType<typeof mapWithConcurrency<AuditRecord, string>>> = []
      if (includeDetails && instanceUrl) {
        let done = 0
        details = await mapWithConcurrency(rows, EXPORT_DETAIL_CONCURRENCY, async (audit) => {
          try {
            if (!audit.auditid) return ''
            return summarizeAuditDetail(await fetchAuditDetail(audit.auditid, controller.signal))
          } finally {
            setExportProgress(`Retrieving change details ${++done} of ${rows.length}`)
          }
        }, () => controller.signal.aborted)
      }
      if (controller.signal.aborted) {
        setExportNotice('Export canceled. No file was created.')
        return
      }
      const headers = ['Changed Date', 'Event', 'Operation', 'Entity', 'Record ID', 'Changed By', 'Calling User', 'Additional Info', 'Transaction ID', 'Audit ID']
      if (includeDetails) headers.push('Change Details')
      let failed = 0
      const body = rows.map((a, i) => {
        const cells: unknown[] = [
          a.createdon ?? '',
          getActionLabel(a),
          getOperationLabel(a),
          getEntityLabel(a),
          a._objectid_value ?? '',
          getChangedByLabel(a),
          getCallingUserLabel(a) ?? '',
          a.useradditionalinfo ?? '',
          a.transactionid ?? '',
          a.auditid ?? '',
        ]
        if (includeDetails) {
          const r = details[i]
          if (r && r.ok) cells.push(r.value)
          else { failed++; cells.push('Details unavailable') }
        }
        return cells
      })
      const blob = new Blob([buildCsv(headers, body)], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `dataverse-audit-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      const scope = allItems.length === rows.length ? '' : ` of ${allItems.length} loaded`
      setExportNotice(
        `Exported ${rows.length} record${rows.length === 1 ? '' : 's'}${scope}.` +
        (pageNextToken ? ' More records exist on the server; load more before exporting to include them.' : '') +
        (failed ? ` Change details could not be retrieved for ${failed} record${failed === 1 ? '' : 's'}.` : '')
      )
    } catch (e: unknown) {
      setExportNotice(e instanceof Error ? `Export failed: ${e.message}` : 'Export failed.')
    } finally {
      setExportBusy(false)
      setExportProgress(null)
    }
  }, [sortedItems, exportBusy, instanceUrl, fetchAuditDetail, allItems.length, pageNextToken])

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: allItems.length }
    ACTION_CATEGORIES.slice(1).forEach(cat => {
      if ('actions' in cat) {
        const allowed = new Set(cat.actions as unknown as number[])
        counts[cat.id] = allItems.filter(a => { const n = getActionNum(a); return n !== null && allowed.has(n) }).length
      }
    })
    return counts
  }, [allItems])

  const loadMore = useCallback(async () => {
    if (!instanceUrl || !pageNextToken || pageLoading) return
    const myGeneration = generation.current
    setPageLoading(true)
    setPageError(null)
    try {
      const params = new URLSearchParams({ instanceUrl, next: pageNextToken })
      const res = await fetch(`/api/power-platform/dataverse/query?${params}`)
      const json = await res.json()
      if (myGeneration !== generation.current) return
      if (!res.ok) {
        setPageError(json.hint || json.error || `HTTP ${res.status}`)
      } else {
        const newItems: AuditRecord[] = Array.isArray(json?.value) ? json.value : []
        setAllItems(prev => [...prev, ...newItems])
        setPageNextToken(json?.next ?? null)
      }
    } catch (e: unknown) {
      if (myGeneration === generation.current) setPageError(e instanceof Error ? e.message : 'Failed to load more records')
    } finally {
      setPageLoading(false)
    }
  }, [instanceUrl, pageNextToken, pageLoading])

  if (!isOpen) return null

  const auditColumns: DataTableColumn<AuditRecord>[] = [
    {
      key: 'createdon',
      header: 'Changed Date',
      sortable: true,
      rowHeader: true,
      className: 'whitespace-nowrap text-xs',
      cell: (audit) => <DateTime value={audit.createdon} fallback="—" />,
    },
    {
      key: 'action',
      header: 'Event',
      sortable: true,
      cell: (audit) => (
        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${actionCategoryBadge(getActionNum(audit))}`}>
          {getActionLabel(audit)}
        </span>
      ),
    },
    {
      key: 'operation',
      header: 'Operation',
      cell: (audit) => (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-(--portal-standard-surface) text-(--portal-standard-text)">
          {getOperationLabel(audit)}
        </span>
      ),
    },
    { key: 'entity', header: 'Entity', sortable: true, className: 'text-xs', cell: (audit) => getEntityLabel(audit) },
    {
      key: 'user',
      header: 'Changed By',
      sortable: true,
      className: 'text-xs wrap-anywhere',
      cell: (audit) => {
        const callingUser = getCallingUserLabel(audit)
        return (
          <>
            <span>{getChangedByLabel(audit)}</span>
            {callingUser && (
              <span className="block text-xs text-(--portal-standard-muted)">via {callingUser}</span>
            )}
            {audit.useradditionalinfo && (
              <span className="block text-xs text-(--portal-standard-muted) italic">{audit.useradditionalinfo}</span>
            )}
          </>
        )
      },
    },
    {
      key: 'details',
      header: 'Details',
      className: 'whitespace-nowrap space-x-1.5',
      cell: (audit) => {
        const actionNum = getActionNum(audit)
        const isLoadingThis = detailLoading === audit.auditid
        return (
          <>
            {instanceUrl && audit.auditid && (
              <button
                type="button"
                onClick={() => loadDetail(audit)}
                disabled={isLoadingThis}
                className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) hover:bg-(--portal-standard-warning-bg) disabled:opacity-50 transition-colors"
                title="Retrieve full change details (RetrieveAuditDetails)"
              >
                {isLoadingThis ? (
                  <span className="inline-block w-3 h-3 border-2 border-(--portal-standard-warning-text) border-t-transparent rounded-full animate-spin" />
                ) : '🔍'}
                Details
              </button>
            )}
            {instanceUrl && audit._objectid_value && audit.objecttypecode && actionNum !== null && RECORD_HISTORY_ACTIONS.has(actionNum) && (
              <button
                type="button"
                onClick={() => setHistoryTarget({ table: audit.objecttypecode as string, recordId: audit._objectid_value as string })}
                className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 transition-colors"
                title="View every audited change to this record (RetrieveRecordChangeHistory)"
              >
                Record history
              </button>
            )}
          </>
        )
      },
    },
  ]

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
        <DialogContent
          size="full"
          unstyled
          showClose={false}
          aria-describedby={undefined}
          className="bg-(--portal-standard-panel) rounded-xl shadow-2xl overflow-hidden flex flex-col"
        >
          {/* Header */}
          <div className="bg-gradient-to-r from-amber-500 to-amber-600 dark:from-amber-700 dark:to-amber-800 text-white px-6 py-2.5 flex items-center justify-between flex-shrink-0">
            <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
            <button type="button" onClick={onClose} className="text-white hover:text-gray-200 text-2xl leading-none" aria-label="Close">x</button>
          </div>

          {/* Toolbar */}
          {!loading && !error && (allItems.length > 0 || queryActive || filtersOpen) && (
            <div className="border-b border-(--portal-standard-border) bg-(--portal-standard-surface) px-4 py-2 flex-shrink-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFiltersOpen(o => !o)}
                  aria-expanded={filtersOpen}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                >
                  Filters{queryActive ? ' (active)' : ''}
                </button>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void exportCsv(false)}
                    disabled={exportBusy || sortedItems.length === 0}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
                  >
                    Export CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void exportCsv(true)}
                    disabled={exportBusy || sortedItems.length === 0 || !instanceUrl || sortedItems.length > EXPORT_DETAILS_MAX}
                    title={sortedItems.length > EXPORT_DETAILS_MAX ? `Narrow the view to ${EXPORT_DETAILS_MAX} records or fewer to include change details.` : 'Retrieves each record\u2019s old and new values (one request per record).'}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
                  >
                    Export CSV with change details
                  </button>
                  {exportBusy && (
                    <button
                      type="button"
                      onClick={() => exportAbort.current?.abort()}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/30 hover:bg-(--portal-standard-danger-bg)"
                    >
                      Cancel export
                    </button>
                  )}
                </div>
              </div>
              {(exportProgress || exportNotice) && (
                <p role="status" aria-live="polite" className="text-xs text-(--portal-standard-muted)">{exportProgress ?? exportNotice}</p>
              )}
              {filtersOpen && instanceUrl && (
                <div className="rounded-lg border border-(--portal-standard-border) bg-white/60 dark:bg-(--portal-standard-panel)/40 p-2.5">
                  <AuditFiltersPanel
                    instanceUrl={instanceUrl}
                    draft={draft}
                    onChange={setDraft}
                    onApply={() => void runQuery(draft)}
                    onReset={resetQuery}
                    busy={queryBusy}
                    error={queryError}
                    tableOptions={tableOptions}
                    categories={ACTION_CATEGORIES}
                  />
                  <p className="mt-1.5 text-xs text-(--portal-standard-muted)">
                    Filters run against Dataverse and return the newest {AUDIT_PAGE_SIZE} matching records first. The chips and search below only narrow what is already loaded.
                  </p>
                </div>
              )}
              {!filtersOpen && queryError && <p role="alert" className="text-xs text-(--portal-standard-danger-text)">{queryError}</p>}
              <div className="flex flex-wrap gap-1.5">
                {ACTION_CATEGORIES.map(cat => {
                  const count = categoryCounts[cat.id] ?? 0
                  const active = category === cat.id
                  if (cat.id !== 'all' && count === 0) return null
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setCategory(cat.id)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                        active
                          ? 'bg-amber-500 text-white'
                          : 'bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-muted) border border-(--portal-standard-border) hover:border-(--portal-standard-warning-text)'
                      }`}
                    >
                      {cat.label}
                      <span className={`rounded-full px-1 text-[10px] ${active ? 'bg-amber-400' : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'}`}>
                        {count}
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className="relative">
                <input
                  type="search"
                  aria-label="Search audit records"
                  placeholder="Search by entity, user, event, GUID..."
                  value={searchText}
                  onChange={e => setSearchText(e.target.value)}
                  className="w-full text-sm rounded-lg border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) px-3 py-1.5 pl-8 focus:outline-none focus:ring-1 focus:ring-amber-400"
                />
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-(--portal-standard-muted) text-xs">🔍</span>
              </div>
              {filteredItems.length !== allItems.length && (
                <p className="text-xs text-(--portal-standard-muted)">Showing {filteredItems.length} of {allItems.length} records</p>
              )}
            </div>
          )}

          {/* Body */}
          <div className="flex-1 overflow-auto">
            {loading && (
              <div className="flex items-center justify-center py-16">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-(--portal-standard-warning-text) dark:border-amber-400" />
              </div>
            )}
            {error && (
              <div className="m-6 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-3 rounded">
                <div className="font-semibold mb-1">Error loading audit logs</div>
                <div className="text-sm">{error}</div>
              </div>
            )}
            {!loading && !error && allItems.length === 0 && (
              <div className="text-center py-16 text-(--portal-standard-muted)">
                {queryActive
                  ? 'No audit records match these filters. Adjust or reset the filters to see more.'
                  : 'No audit records found. Ensure auditing is enabled for this environment.'}
              </div>
            )}
            {!loading && !error && allItems.length > 0 && filteredItems.length === 0 && (
              <div className="text-center py-12 text-(--portal-standard-muted)">No records match the current filter.</div>
            )}
            {detailError && (
              <div className="mx-6 mt-4 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-2 rounded text-sm">
                <span className="font-semibold">Detail error: </span>{detailError}
              </div>
            )}
            {!loading && !error && filteredItems.length > 0 && (
              <DataTable<AuditRecord>
                caption="Audit records"
                columns={auditColumns}
                rows={sortedItems}
                loadedCount={allItems.length}
                getRowKey={(audit, idx) => audit.auditid || String(idx)}
                sort={sort ? { key: sort.key, direction: sort.dir } : null}
                onSortChange={(next) => toggleSort(next.key as SortKey)}
              />
            )}
          </div>

          {/* Pagination footer */}
          {!loading && !error && (pageNextToken || pageLoading || pageError) && (
            <div className="flex-shrink-0 border-t border-(--portal-standard-border) bg-(--portal-standard-surface) px-5 py-3 flex items-center justify-between gap-4">
              <span className="text-xs text-(--portal-standard-muted)">
                {allItems.length} records loaded
              </span>
              <div className="flex items-center gap-3">
                {pageError && (
                  <span className="text-xs text-(--portal-standard-danger-text)">{pageError}</span>
                )}
                {pageNextToken && (
                  <button
                    type="button"
                    onClick={loadMore}
                    disabled={pageLoading}
                    className="inline-flex items-center gap-2 px-4 py-1.5 text-sm font-medium rounded-lg bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50 transition-colors"
                  >
                    {pageLoading && (
                      <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    )}
                    {pageLoading ? 'Loading...' : 'Load more'}
                  </button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {detailPanel && (
        <AuditDetailPanel detail={detailPanel} onClose={() => setDetailPanel(null)} />
      )}
      {historyTarget && instanceUrl && (
        <AuditRecordHistoryDialog
          instanceUrl={instanceUrl}
          table={historyTarget.table}
          recordId={historyTarget.recordId}
          onClose={() => setHistoryTarget(null)}
        />
      )}
    </>
  )
}
