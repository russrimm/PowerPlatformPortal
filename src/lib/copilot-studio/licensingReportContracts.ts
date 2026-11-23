import { z } from 'zod'

export const LICENSING_REPORT = 'BillingDetailsPerEnvironment'
export const LICENSING_REPORT_NAMES = ['FeatureDetailsPerResource', LICENSING_REPORT] as const
export type LicensingReportName = typeof LICENSING_REPORT_NAMES[number]
// The provider also serializes UTC billing days as midnight with seven fractional digits.
export const LicensingReportBilledDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}(?: 00:00:00\.0000000|T00:00:00(?:\.0{1,7})?Z)?$/)
  .transform(value => value.slice(0, 10))
  .pipe(z.iso.date())

export const ReportDiagnosticSchema = z.object({
  referenceId: z.uuid(),
  operation: z.enum(['submit', 'status', 'download']),
  status: z.number().int().min(400).max(599),
  code: z.enum([
    'NotFound', 'ResourceNotFound', 'InvalidApiVersion', 'UnsupportedApiVersion',
    'Unauthorized', 'Forbidden', 'AccessDenied', 'FeatureNotEnabled', 'TenantNotEnabled', 'BadRequest',
  ]).optional(),
  requestId: z.uuid().optional(),
  bodyFormat: z.enum(['json', 'invalid-json', 'not-json', 'not-read']),
}).strict()
export type ReportDiagnostic = z.infer<typeof ReportDiagnosticSchema>

export const REPORT_COLUMNS = [
  'BilledDate', 'BillingPlatform', 'TenantID', 'EnvironmentID', 'EnvironmentName', 'EnvironmentType',
  'EntitlementID', 'BillingPolicyId', 'AllocatedCapacityPackCredits', 'CapacityPackCreditsConsumed', 'PayGoConsumedQuantity',
] as const
export const FEATURE_REPORT_COLUMNS = [
  'ConsumptionDate', 'BillingPlatform', 'EnvironmentID', 'EnvironmentName', 'EnvironmentType',
  'ResourceID', 'ResourceName', 'ResourceType', 'Product', 'HarnessType', 'ScenarioName', 'Feature',
  'Channel', 'KnowledgeSources', 'ToolUsed', 'LLMModel', 'BilledCredits', 'NonBilledCredits',
] as const

export function reportColumns(reportName: LicensingReportName, granularity: 'Daily' | 'Summary') {
  const columns = reportName === 'FeatureDetailsPerResource' ? FEATURE_REPORT_COLUMNS : REPORT_COLUMNS
  return columns.filter(column => granularity === 'Daily' ||
    !['BilledDate', 'ConsumptionDate', 'AllocatedCapacityPackCredits'].includes(column))
}

export function creditColumns(reportName: LicensingReportName): readonly string[] {
  return reportName === 'FeatureDetailsPerResource'
    ? ['BilledCredits', 'NonBilledCredits'] : ['CapacityPackCreditsConsumed', 'PayGoConsumedQuantity']
}

export function defaultReportDates(now = new Date()) {
  const end = new Date(now)
  end.setUTCDate(end.getUTCDate() - 1)
  const start = new Date(now)
  start.setUTCDate(start.getUTCDate() - 14)
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) }
}

export const LicensingReportRequestSchema = z.object({
  reportName: z.enum(LICENSING_REPORT_NAMES).default(LICENSING_REPORT),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  granularity: z.enum(['Daily', 'Summary']).default('Daily'),
  format: z.enum(['csv', 'json']).default('csv'),
}).strict().refine(value => value.endDate >= value.startDate, {
  message: 'End date must be on or after start date.', path: ['endDate'],
})

export type LicensingReportRequest = z.infer<typeof LicensingReportRequestSchema>
export type ReportColumn = typeof REPORT_COLUMNS[number] | typeof FEATURE_REPORT_COLUMNS[number]

export const REPORT_COLUMN_DESCRIPTIONS: Record<ReportColumn, string> = {
  TenantID: 'Tenant GUID, when reported.',
  EnvironmentID: 'Power Platform environment ID.',
  EnvironmentName: 'Environment display name.',
  EnvironmentType: 'Environment type.',
  BillingPlatform: 'Billing platform that produced the row.',
  EntitlementID: 'Entitlement (capacity) ID.',
  BillingPolicyId: 'Pay-as-you-go billing policy ID, when present.',
  AllocatedCapacityPackCredits: 'Allocated capacity-pack credits. Daily only; do not sum across dates or environments.',
  CapacityPackCreditsConsumed: 'Credits consumed from capacity packs; summed across the range for Summary.',
  PayGoConsumedQuantity: 'Credits consumed through pay-as-you-go; summed across the range for Summary.',
  BilledDate: 'Billing date in UTC. Daily only.',
  ConsumptionDate: 'Consumption date in UTC. Daily only.',
  ResourceID: 'Agent or resource ID; scope together with EnvironmentID.',
  ResourceName: 'Agent or resource display name.',
  ResourceType: 'Resource type.',
  Product: 'Product that consumed credits.',
  HarnessType: 'Agent harness type.',
  ScenarioName: 'Consumption scenario.',
  Feature: 'Feature that consumed credits.',
  Channel: 'Channel associated with consumption.',
  KnowledgeSources: 'Knowledge sources associated with consumption.',
  ToolUsed: 'Tool associated with consumption.',
  LLMModel: 'Language model associated with consumption.',
  BilledCredits: 'Billed feature credits. Not equivalent to capacity-pack funding.',
  NonBilledCredits: 'Nonbilled feature credits. Not equivalent to pay-as-you-go funding.',
}

export interface LicensingReportPreview {
  headers: string[]
  rows: string[][]
}

export type LicensingReportOperation = { auditWarning?: boolean } & (
  | { status: 'Running'; operationUrl: string; retryAfterSeconds: number | null; pollingWarning?: boolean; tenantId: string }
  | { status: 'Succeeded'; fileUrl: string; fileName: string; tenantId: string }
  | { status: 'Failed'; error: string; tenantId: string }
)
