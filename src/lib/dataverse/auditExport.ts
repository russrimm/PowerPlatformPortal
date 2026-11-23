// Pure helpers for audit CSV export and for rendering AuditDetail payloads as text.

type Dict = Record<string, unknown>

const FORMATTED = '@OData.Community.Display.V1.FormattedValue'

/** Display value for an attribute in an AuditDetail OldValue/NewValue entity. */
export function getAuditFieldValue(entity: Dict, key: string): string {
  const formatted = entity[`${key}${FORMATTED}`]
  if (formatted !== undefined && formatted !== null) return String(formatted)
  const value = entity[key]
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** Attribute keys present in an OldValue/NewValue pair, excluding OData annotations. */
export function getAuditFieldKeys(oldValue: Dict, newValue: Dict): string[] {
  return Array.from(new Set([...Object.keys(oldValue), ...Object.keys(newValue)])).filter((k) => !k.startsWith('@'))
}

// A leading formula character makes spreadsheet apps evaluate the cell, so neutralize it.
const FORMULA_PREFIX = /^[=+\-@\t\r]/

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (FORMULA_PREFIX.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function buildCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','))
  // The byte-order mark lets Excel open the file as UTF-8.
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

function typeName(detail: Dict): string {
  const type = detail['@odata.type']
  return typeof type === 'string' ? type.replace(/^#?Microsoft\.Dynamics\.CRM\./, '') : ''
}

function asDict(value: unknown): Dict {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {}
}

function asList(value: unknown): Dict[] {
  return Array.isArray(value) ? value.map(asDict) : []
}

/** One-line, human-readable summary of an AuditDetail payload suitable for a CSV cell. */
export function summarizeAuditDetail(detail: unknown): string {
  const d = asDict(detail)
  switch (typeName(d)) {
    case 'AttributeAuditDetail': {
      const oldValue = asDict(d.OldValue)
      const newValue = asDict(d.NewValue)
      return getAuditFieldKeys(oldValue, newValue)
        .map((key) => {
          const before = key in oldValue ? getAuditFieldValue(oldValue, key) : ''
          const after = key in newValue ? getAuditFieldValue(newValue, key) : ''
          return before === after ? '' : `${key}: ${before || '(empty)'} -> ${after || '(empty)'}`
        })
        .filter(Boolean)
        .join('; ')
    }
    case 'RelationshipAuditDetail': {
      const targets = asList(d.TargetRecords)
        .map((r) => `${r.LogicalName ?? ''} ${r.Name ?? r.Id ?? ''}`.trim())
        .filter(Boolean)
      return [d.RelationshipName ? `Relationship: ${String(d.RelationshipName)}` : '', targets.join(', ')]
        .filter(Boolean)
        .join('; ')
    }
    case 'ShareAuditDetail': {
      const principal = asDict(d.Principal)
      return [
        principal.Name || principal.Id ? `Principal: ${String(principal.Name ?? principal.Id)}` : '',
        d.OldPrivileges != null ? `Old: ${String(d.OldPrivileges) || 'None'}` : '',
        d.NewPrivileges != null ? `New: ${String(d.NewPrivileges) || 'None'}` : '',
      ]
        .filter(Boolean)
        .join('; ')
    }
    case 'RolePrivilegeAuditDetail': {
      const added = asList(d.NewRolePrivileges).length
      const removed = asList(d.OldRolePrivileges).length
      return `Privileges: ${added} new, ${removed} old`
    }
    case 'UserAccessAuditDetail':
      return [d.AccessTime ? `Access time: ${String(d.AccessTime)}` : '', d.Interval ? `Interval: ${String(d.Interval)}` : '']
        .filter(Boolean)
        .join('; ')
    default:
      return ''
  }
}

/**
 * Runs `worker` over `items` with at most `limit` calls in flight and returns results in input order.
 * Each result is captured individually so one failure never discards completed work.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  shouldStop: () => boolean = () => false,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown } | undefined>> {
  const results: Array<{ ok: true; value: R } | { ok: false; error: unknown } | undefined> = new Array(items.length)
  let cursor = 0
  const run = async () => {
    while (cursor < items.length && !shouldStop()) {
      const index = cursor++
      try {
        results[index] = { ok: true, value: await worker(items[index], index) }
      } catch (error) {
        results[index] = { ok: false, error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run))
  return results
}
