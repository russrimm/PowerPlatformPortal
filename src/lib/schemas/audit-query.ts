import { z } from 'zod'
import { GUID_RE } from '@/lib/validators'

export const AUDIT_QUERY_MAX_DAYS = 180
export const AuditQueryIdSchema = z.string().regex(GUID_RE)
const filterText = z.string().min(1).max(1024)
const filters = z.array(filterText).max(100).optional()

export const AuditQueryCreateSchema = z.object({
  displayName: z.string().max(256).optional(),
  filterStartDateTime: z.string().datetime({ offset: true }),
  filterEndDateTime: z.string().datetime({ offset: true }),
  recordTypeFilters: z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,127}$/)).max(250).optional(),
  keywordFilter: z.string().max(1024).optional(),
  serviceFilter: z.string().max(256).optional(),
  operationFilters: filters,
  userPrincipalNameFilters: filters,
  ipAddressFilters: filters,
  objectIdFilters: filters,
  administrativeUnitIdFilters: z.array(AuditQueryIdSchema).max(100).optional(),
}).strict().refine(
  value => Date.parse(value.filterStartDateTime) < Date.parse(value.filterEndDateTime),
  { message: 'Start must be before end', path: ['filterEndDateTime'] },
).refine(
  value => Date.parse(value.filterEndDateTime) - Date.parse(value.filterStartDateTime) <= AUDIT_QUERY_MAX_DAYS * 86_400_000,
  { message: 'Choose a range of 180 days or less', path: ['filterEndDateTime'] },
)

export const AuditQueryPageSchema = z.object({
  top: z.coerce.number().int().min(1).max(1000).default(200),
  skipToken: z.string().min(1).max(24000).optional(),
}).strict()

export interface AuditQuery {
  id: string
  status: string
  displayName?: string
  filterStartDateTime?: string
  filterEndDateTime?: string
  auditPersistenceFailed?: boolean
}

export interface AuditQueryRecord {
  id?: string
  recordId?: string
  createdDateTime?: string
  activityDateTime?: string
  service?: string
  operation?: string
  userPrincipalName?: string
  clientIP?: string
  clientIp?: string
  [key: string]: unknown
}

export interface AuditQueryRecordsPage {
  value: AuditQueryRecord[]
  nextSkipToken: string | null
  hasMore: boolean
  complete: boolean
  pagesFetched: number
  fetchedAt: string
  latestEventDateTime: string | null
  storagePersisted: boolean
  '@odata.nextLink'?: string
}
