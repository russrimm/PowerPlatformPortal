// Pure helpers that build Dataverse Web API query options for the `audits` table.
// Every user-supplied value is validated against a strict grammar or escaped for the
// OData string grammar before it is placed in a `$filter`.

// Fields per the Dataverse audit EntityType schema. `attributemask` is excluded because
// Microsoft documents it as not for consumption. Only one of userid/callinguserid can be
// expanded per request, so the calling user is read from its formatted lookup value.
export const AUDIT_SELECT =
  'auditid,createdon,action,operation,objecttypecode,_objectid_value,_userid_value,_callinguserid_value,transactionid,useradditionalinfo'
export const AUDIT_EXPAND = 'userid($select=fullname,domainname)'
export const AUDIT_PAGE_SIZE = 100

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TABLE_RE = /^[a-z_][a-z0-9_]*$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface AuditQueryFilters {
  /** Inclusive start day, `yyyy-mm-dd`, interpreted in the viewer's local time zone. */
  from: string
  /** Inclusive end day, `yyyy-mm-dd`, interpreted in the viewer's local time zone. */
  to: string
  /** Table logical name, for example `account`. */
  table: string
  /** systemuserid of the user who made the change. */
  userId: string
  /** Audit action codes to include. Empty means all actions. */
  actions: readonly number[]
}

export const EMPTY_AUDIT_FILTERS: AuditQueryFilters = { from: '', to: '', table: '', userId: '', actions: [] }

export function hasActiveAuditFilters(filters: AuditQueryFilters): boolean {
  return Boolean(filters.from || filters.to || filters.table.trim() || filters.userId || filters.actions.length)
}

function parseLocalDay(value: string): Date | null {
  if (!DATE_RE.test(value)) return null
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null
  return date
}

function toODataDateTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function formatLocalDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Inclusive day range ending today. `days` of 1 means today only. */
export function recentDaysRange(days: number, now: Date = new Date()): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (Math.max(1, days) - 1))
  return { from: formatLocalDay(start), to: formatLocalDay(now) }
}

/** Returns a user-facing message for the first invalid filter, or null when all are valid. */
export function validateAuditFilters(filters: AuditQueryFilters): string | null {
  const from = filters.from ? parseLocalDay(filters.from) : null
  const to = filters.to ? parseLocalDay(filters.to) : null
  if (filters.from && !from) return 'Enter a valid start date.'
  if (filters.to && !to) return 'Enter a valid end date.'
  if (from && to && from.getTime() > to.getTime()) return 'The start date must be on or before the end date.'
  const table = filters.table.trim()
  if (table && !TABLE_RE.test(table.toLowerCase())) {
    return 'Enter a table logical name that uses only letters, numbers, and underscores, such as account.'
  }
  if (filters.userId && !GUID_RE.test(filters.userId)) return 'Select a user from the search results.'
  if (filters.actions.some((a) => !Number.isInteger(a) || a < 0)) return 'Invalid event type.'
  return null
}

/** Builds the OData `$filter` for the supplied filters, or undefined when none apply. Throws on invalid input. */
export function buildAuditFilter(filters: AuditQueryFilters): string | undefined {
  const invalid = validateAuditFilters(filters)
  if (invalid) throw new Error(invalid)

  const clauses: string[] = []
  const from = filters.from ? parseLocalDay(filters.from) : null
  const to = filters.to ? parseLocalDay(filters.to) : null
  if (from) clauses.push(`createdon ge ${toODataDateTime(from)}`)
  if (to) {
    const dayAfter = new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1)
    clauses.push(`createdon lt ${toODataDateTime(dayAfter)}`)
  }
  const table = filters.table.trim().toLowerCase()
  if (table) clauses.push(`objecttypecode eq '${table}'`)
  if (filters.userId) clauses.push(`_userid_value eq ${filters.userId}`)
  if (filters.actions.length) {
    const unique = Array.from(new Set(filters.actions))
    clauses.push(`(${unique.map((a) => `action eq ${a}`).join(' or ')})`)
  }
  return clauses.length ? clauses.join(' and ') : undefined
}

/** Query-string parameters for `/api/power-platform/dataverse/query` against the audits table. */
export function buildAuditQueryParams(instanceUrl: string, filters: AuditQueryFilters): URLSearchParams {
  const params = new URLSearchParams({
    instanceUrl,
    entitySet: 'audits',
    $select: AUDIT_SELECT,
    $expand: AUDIT_EXPAND,
    $orderby: 'createdon desc',
    $top: String(AUDIT_PAGE_SIZE),
    includeAnnotations: 'true',
  })
  const filter = buildAuditFilter(filters)
  if (filter) params.set('$filter', filter)
  return params
}

/** Escapes a value for use inside a single-quoted OData string literal. */
export function escapeODataString(value: string): string {
  return value.replace(/'/g, "''")
}

/** Query-string parameters that search active users by name or sign-in name. */
export function buildUserSearchParams(instanceUrl: string, term: string): URLSearchParams {
  const safe = escapeODataString(term.trim().slice(0, 100))
  return new URLSearchParams({
    instanceUrl,
    entitySet: 'systemusers',
    $select: 'systemuserid,fullname,domainname',
    $filter: `isdisabled eq false and (contains(fullname,'${safe}') or contains(domainname,'${safe}'))`,
    $orderby: 'fullname asc',
    $top: '8',
  })
}

/** Query-string parameters that resolve a table logical name to its entity set name. */
export function buildEntitySetLookupParams(instanceUrl: string, logicalName: string): URLSearchParams {
  const name = logicalName.trim().toLowerCase()
  if (!TABLE_RE.test(name)) throw new Error('Invalid table logical name.')
  return new URLSearchParams({
    instanceUrl,
    entitySet: 'EntityDefinitions',
    $select: 'LogicalName,EntitySetName',
    $filter: `LogicalName eq '${name}'`,
  })
}
