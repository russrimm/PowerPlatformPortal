'use client'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { getAuditFieldKeys, getAuditFieldValue } from '@/lib/dataverse/auditExport'

interface AttributeChangeDetail {
  OldValue?: Record<string, unknown>
  NewValue?: Record<string, unknown>
}

type ChangeType = 'new' | 'deleted' | 'changed' | 'unchanged'

interface FieldChangeRow {
  key: string
  inOld: boolean
  inNew: boolean
  oldVal: string
  newVal: string
  changeType: ChangeType
}

const CHANGE_LABELS: Record<ChangeType, string> = { new: 'New', deleted: 'Deleted', changed: 'Changed', unchanged: '' }

function renderValue(present: boolean, value: string) {
  if (!present) return <span className="portal-standard-muted">—</span>
  return value || <span className="italic portal-standard-muted">empty</span>
}

const FIELD_CHANGE_COLUMNS: DataTableColumn<FieldChangeRow>[] = [
  { key: 'field', header: 'Field', rowHeader: true, className: 'font-mono text-xs portal-standard-muted', exportValue: (row) => row.key, cell: (row) => row.key },
  { key: 'oldValue', header: 'Old Value', className: 'max-w-xs break-all', exportValue: (row) => (row.inOld ? row.oldVal : ''), cell: (row) => renderValue(row.inOld, row.oldVal) },
  { key: 'newValue', header: 'New Value', className: 'max-w-xs break-all', exportValue: (row) => (row.inNew ? row.newVal : ''), cell: (row) => renderValue(row.inNew, row.newVal) },
  {
    key: 'change',
    header: 'Change',
    exportValue: (row) => CHANGE_LABELS[row.changeType],
    cell: (row) => {
      if (row.changeType === 'new') return <span className="portal-standard-status portal-standard-status-success">New</span>
      if (row.changeType === 'deleted') return <span className="portal-standard-status portal-standard-status-danger">Deleted</span>
      if (row.changeType === 'changed') return <span className="portal-standard-status portal-standard-status-info">Changed</span>
      return null
    },
  },
]

export default function AttributeChangeTable({ detail }: { detail: AttributeChangeDetail }) {
  const old = detail.OldValue || {}
  const nw = detail.NewValue || {}
  const allKeys = getAuditFieldKeys(old, nw)

  if (allKeys.length === 0) {
    return <p className="portal-standard-muted text-sm italic">No field-level data returned.</p>
  }

  const rows: FieldChangeRow[] = allKeys.map(key => {
    const oldVal = getAuditFieldValue(old, key)
    const newVal = getAuditFieldValue(nw, key)
    const inOld = key in old
    const inNew = key in nw
    const changeType: ChangeType = !inOld ? 'new' : !inNew ? 'deleted' : oldVal !== newVal ? 'changed' : 'unchanged'
    return { key, inOld, inNew, oldVal, newVal, changeType }
  })

  return (
    <DataTable<FieldChangeRow>
      caption="Audit field changes"
      columns={FIELD_CHANGE_COLUMNS}
      rows={rows}
      getRowKey={(row) => row.key}
    />
  )
}
