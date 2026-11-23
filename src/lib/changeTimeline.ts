import type { StoredAuditLogRecord } from '@/lib/dto/audit-log'
import type { ServiceHealthRow } from '@/lib/health/types'

export type ChangeTimelineKind =
  | 'portal-action'
  | 'service-health'
  | 'message-center'
  | 'azure-health'
  | 'azure-retirement'
  | 'incident'
  | 'change-freeze'

export interface ChangeTimelineItem {
  id: string
  kind: ChangeTimelineKind
  title: string
  occurredAt: string
  service?: string
  services?: string[]
  actor?: string
  targetType?: string
  targetId?: string
  status?: string
  summary?: string
  sourceUrl?: string
  future?: boolean
  raw?: unknown
}

export interface ChangeFreezeWindow {
  id: string
  name: string
  start: string
  end: string
  reason?: string
  createdAt: string
  createdBy?: string
}

export interface MessageCenterTimelineInput {
  id?: string
  title?: string
  service?: string | string[]
  services?: string[]
  lastUpdated?: string
  lastModifiedDateTime?: string
  published?: string
  startDateTime?: string
  endDateTime?: string
  actionRequiredByDateTime?: string
  category?: string
  severity?: string
  summary?: string
  content?: string
  isMajorChange?: boolean
}

export interface ServiceRetirementTimelineInput {
  id?: string
  ServiceID?: string
  serviceId?: string
  problem?: string
  solution?: string
  impact?: string
  retirementDate?: string
  lastUpdated?: string
  resourceId?: string
  resourceName?: string
  subscriptionId?: string
}

export interface AzureHealthTimelineInput {
  id?: string
  name?: string
  type?: string
  properties?: {
    title?: string
    eventType?: string
    status?: string
    summary?: string
    impactStartTime?: string
    impactMitigationTime?: string
    lastUpdateTime?: string
    trackingId?: string
    level?: string
    impactedServices?: Array<{ serviceName?: string }>
  }
}

export interface IncidentTimelineInput {
  sys_id?: string
  number?: string | { display_value?: string; value?: string }
  short_description?: string | { display_value?: string; value?: string }
  description?: string | { display_value?: string; value?: string }
  opened_at?: string | { display_value?: string; value?: string }
  sys_created_on?: string | { display_value?: string; value?: string }
  priority?: string | { display_value?: string; value?: string }
  state?: string | { display_value?: string; value?: string }
  business_service?: string | { display_value?: string; value?: string }
}

export interface TimelineFilters {
  start?: string
  end?: string
  service?: string
  services?: string[]
  actor?: string
  targetId?: string
  targetType?: string
}

export interface BuildTimelineInput {
  auditRecords?: StoredAuditLogRecord[]
  serviceHealth?: ServiceHealthRow[]
  messages?: MessageCenterTimelineInput[]
  azureHealthEvents?: AzureHealthTimelineInput[]
  retirements?: ServiceRetirementTimelineInput[]
  incidents?: IncidentTimelineInput[]
  freezeWindows?: ChangeFreezeWindow[]
  filters?: TimelineFilters
}

export interface ForwardCalendarOptions {
  now?: Date
  horizonDays?: number
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

function fieldValue(value: unknown): string | undefined {
  if (typeof value === 'object' && value !== null) {
    const maybe = value as { display_value?: unknown; value?: unknown }
    return asString(maybe.display_value) ?? asString(maybe.value)
  }
  return asString(value)
}

function validIso(value: unknown): string | undefined {
  const text = asString(value)
  if (!text) return undefined
  const time = Date.parse(text)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

function textIncludes(value: string | undefined, expected: string | undefined): boolean {
  if (!expected) return true
  return (value ?? '').toLowerCase().includes(expected.toLowerCase())
}

function inWindow(item: ChangeTimelineItem, filters?: TimelineFilters): boolean {
  const occurredAt = Date.parse(item.occurredAt)
  if (!Number.isFinite(occurredAt)) return false
  if (filters?.start && occurredAt < Date.parse(filters.start)) return false
  if (filters?.end && occurredAt > Date.parse(filters.end)) return false
  if (!textIncludes(item.service, filters?.service)) return false
  const selectedServices = filters?.services
  if (selectedServices?.length && !serviceNames(item.services ?? item.service)
    .some((service) => selectedServices.includes(service))) return false
  if (!textIncludes(item.actor, filters?.actor)) return false
  if (filters?.targetId && item.targetId !== filters.targetId) return false
  if (filters?.targetType && item.targetType !== filters.targetType) return false
  return true
}

function serviceNames(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((entry) => {
    const name = asString(entry)?.trim()
    return name ? [name] : []
  })
}

function sourceList(value: unknown): string | undefined {
  return serviceNames(value).join(', ') || undefined
}

export function getTimelineServices(items: ChangeTimelineItem[]): string[] {
  return [...new Set(items.flatMap((item) => serviceNames(item.services ?? item.service)))]
    .sort((a, b) => a.localeCompare(b))
}

export function filterTimelineItems(items: ChangeTimelineItem[], filters?: TimelineFilters): ChangeTimelineItem[] {
  return items.filter((item) => inWindow(item, filters))
}

export function auditRecordsToTimelineItems(records: StoredAuditLogRecord[] = []): ChangeTimelineItem[] {
  return records.flatMap((record) => {
    const raw = (record.raw && typeof record.raw === 'object' ? record.raw : {}) as Record<string, unknown>
    const occurredAt = validIso(record.activityDateTime ?? raw.activityDateTime ?? raw.createdDateTime)
    if (!occurredAt) return []
    const targetId = asString(raw.targetId) ?? asString(raw.resourceId)
    const targetType = asString(raw.targetType) ?? asString(raw.resourceType)
    const actor = asString(record.userPrincipalName) ?? asString(record.userId) ?? asString(raw.userPrincipalName)
    const operation = asString(record.operation) ?? asString(raw.activityDisplayName) ?? asString(raw.operation)
    const service = asString(record.service) ?? asString(raw.loggedByService) ?? asString(raw.service)
    const freezeOverride = raw.changeFreezeOverride === true || raw.changeFreezeOverride === 'true'

    return [{
      id: `audit:${record.id}`,
      kind: 'portal-action' as const,
      title: operation ?? 'Portal action',
      occurredAt,
      service,
      actor,
      targetId,
      targetType,
      status: asString(record.resultStatus) ?? asString(raw.resultStatus) ?? asString(raw.result),
      summary: freezeOverride ? 'Executed during an active change freeze override.' : undefined,
      sourceUrl: '/audit-logs',
      raw: record,
    }]
  })
}

export function serviceHealthToTimelineItems(rows: ServiceHealthRow[] = []): ChangeTimelineItem[] {
  return rows.flatMap((row) =>
    (row.issues ?? []).flatMap((issue) => {
      const occurredAt = validIso(issue.startDateTime ?? issue.lastModifiedDateTime ?? row.lastUpdatedDateTime)
      if (!occurredAt) return []
      return [{
        id: `service-health:${issue.id}`,
        kind: 'service-health' as const,
        title: issue.title ?? `${row.service ?? 'Microsoft service'} health issue`,
        occurredAt,
        service: issue.service ?? row.service,
        status: issue.status,
        summary: issue.impactDescription,
        sourceUrl: `/service-health/events?issue=${encodeURIComponent(issue.id)}`,
        raw: issue,
      }]
    })
  )
}

export function messagesToTimelineItems(messages: MessageCenterTimelineInput[] = []): ChangeTimelineItem[] {
  return messages.flatMap((message) => {
    const occurredAt = validIso(message.published ?? message.startDateTime ?? message.lastUpdated ?? message.lastModifiedDateTime)
    if (!occurredAt) return []
    return [{
      id: `message:${message.id ?? message.title ?? occurredAt}`,
      kind: 'message-center' as const,
      title: message.title ?? 'Message Center announcement',
      occurredAt,
      service: sourceList(message.services ?? message.service),
      services: serviceNames(message.services ?? message.service),
      status: message.isMajorChange ? 'major change' : (message.severity ?? message.category),
      summary: message.summary ?? message.content,
      sourceUrl: message.id ? `/message/${encodeURIComponent(message.id)}` : '/message-center',
      raw: message,
    }]
  })
}

export function azureHealthEventsToTimelineItems(events: AzureHealthTimelineInput[] = []): ChangeTimelineItem[] {
  return events.flatMap((event) => {
    const props = event.properties ?? {}
    const services = serviceNames(props.impactedServices?.map((service) => service.serviceName))
    const occurredAt = validIso(props.impactStartTime ?? props.lastUpdateTime ?? props.impactMitigationTime)
    if (!occurredAt) return []
    return [{
      id: `azure-health:${event.id ?? props.trackingId ?? occurredAt}`,
      kind: 'azure-health' as const,
      title: props.title ?? props.eventType ?? 'Azure service health event',
      occurredAt,
      service: services.join(', ') || 'Azure',
      services: services.length ? services : ['Azure'],
      status: props.status ?? props.level ?? props.eventType,
      summary: props.summary,
      sourceUrl: '/service-health?tab=azure-events',
      raw: event,
    }]
  })
}

export function retirementsToTimelineItems(retirements: ServiceRetirementTimelineInput[] = []): ChangeTimelineItem[] {
  return retirements.flatMap((retirement) => {
    const occurredAt = validIso(retirement.retirementDate ?? retirement.lastUpdated)
    if (!occurredAt) return []
    return [{
      id: `retirement:${retirement.id ?? retirement.resourceId ?? retirement.ServiceID ?? occurredAt}`,
      kind: 'azure-retirement' as const,
      title: retirement.problem ?? retirement.ServiceID ?? retirement.serviceId ?? 'Azure retirement',
      occurredAt,
      service: 'Azure',
      targetId: retirement.resourceId,
      targetType: retirement.resourceName ? 'azureResource' : undefined,
      status: retirement.impact,
      summary: retirement.solution,
      sourceUrl: '/azure/service-retirements',
      future: Date.parse(occurredAt) > Date.now(),
      raw: retirement,
    }]
  })
}

export function incidentsToTimelineItems(incidents: IncidentTimelineInput[] = []): ChangeTimelineItem[] {
  return incidents.flatMap((incident) => {
    const occurredAt = validIso(fieldValue(incident.opened_at) ?? fieldValue(incident.sys_created_on))
    if (!occurredAt) return []
    const number = fieldValue(incident.number)
    return [{
      id: `incident:${incident.sys_id ?? number ?? occurredAt}`,
      kind: 'incident' as const,
      title: `${number ? `${number}: ` : ''}${fieldValue(incident.short_description) ?? 'Incident opened'}`,
      occurredAt,
      service: fieldValue(incident.business_service),
      status: fieldValue(incident.state) ?? fieldValue(incident.priority),
      summary: fieldValue(incident.description),
      sourceUrl: '/servicenow/incidents',
      raw: incident,
    }]
  })
}

export function freezeWindowsToTimelineItems(windows: ChangeFreezeWindow[] = []): ChangeTimelineItem[] {
  return windows.flatMap((window) => {
    const occurredAt = validIso(window.start)
    if (!occurredAt) return []
    return [{
      id: `freeze:${window.id}`,
      kind: 'change-freeze' as const,
      title: window.name,
      occurredAt,
      status: 'change freeze',
      summary: window.reason,
      sourceUrl: '/change-timeline',
      future: Date.parse(occurredAt) > Date.now(),
      raw: window,
    }]
  })
}

export function buildChangeTimeline(input: BuildTimelineInput): ChangeTimelineItem[] {
  return [
    ...auditRecordsToTimelineItems(input.auditRecords),
    ...serviceHealthToTimelineItems(input.serviceHealth),
    ...messagesToTimelineItems(input.messages),
    ...azureHealthEventsToTimelineItems(input.azureHealthEvents),
    ...retirementsToTimelineItems(input.retirements),
    ...incidentsToTimelineItems(input.incidents),
    ...freezeWindowsToTimelineItems(input.freezeWindows),
  ]
    .filter((item) => inWindow(item, input.filters))
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
}

export function correlateIncidentWindow(
  items: ChangeTimelineItem[],
  incidentAt: string,
  lookbackHours = 24,
): ChangeTimelineItem[] {
  const end = Date.parse(incidentAt)
  if (!Number.isFinite(end)) return []
  const start = end - Math.max(1, lookbackHours) * 60 * 60 * 1000
  return items
    .filter((item) => {
      const occurredAt = Date.parse(item.occurredAt)
      return Number.isFinite(occurredAt) && occurredAt >= start && occurredAt <= end
    })
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
}

export function buildForwardCalendar(
  input: Pick<BuildTimelineInput, 'messages' | 'retirements' | 'freezeWindows'>,
  options: ForwardCalendarOptions = {},
): ChangeTimelineItem[] {
  const now = options.now ?? new Date()
  const horizonDays = Math.max(1, options.horizonDays ?? 90)
  const horizon = now.getTime() + horizonDays * 24 * 60 * 60 * 1000
  const messageEvents = (input.messages ?? []).flatMap((message) => {
    const occurredAt = validIso(message.actionRequiredByDateTime ?? message.endDateTime)
    if (!occurredAt) return []
    return [{
      id: `message-forward:${message.id ?? occurredAt}`,
      kind: 'message-center' as const,
      title: message.title ?? 'Message Center scheduled change',
      occurredAt,
      service: sourceList(message.services ?? message.service),
      services: serviceNames(message.services ?? message.service),
      status: message.actionRequiredByDateTime ? 'action required' : 'rollout',
      summary: message.summary ?? message.content,
      sourceUrl: message.id ? `/message/${encodeURIComponent(message.id)}` : '/message-center',
      future: true,
      raw: message,
    }]
  })

  return [
    ...messageEvents,
    ...retirementsToTimelineItems(input.retirements),
    ...freezeWindowsToTimelineItems(input.freezeWindows),
  ]
    .filter((item) => {
      const occurredAt = Date.parse(item.occurredAt)
      return Number.isFinite(occurredAt) && occurredAt >= now.getTime() && occurredAt <= horizon
    })
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
}
