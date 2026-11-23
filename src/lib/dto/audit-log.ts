export interface AuditLogRecordInput {
  id?: string
  recordId?: string
  activityDateTime?: string
  operation?: string
  service?: string
  userId?: string
  userPrincipalName?: string
  category?: string
  resultStatus?: string
  raw?: Record<string, unknown>
}

export interface AuditLogBatchInput {
  queryId?: string
  source?: "graph" | "power-platform" | "manual"
  records: AuditLogRecordInput[]
}

export interface StoredAuditLogRecord extends AuditLogRecordInput, Record<string, unknown> {
  id: string
  type: "auditRecord"
  tenantId: string
  userId: string
  createdAt: string
  activityDateTime: string
  queryId?: string
}
