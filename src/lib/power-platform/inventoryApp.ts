import { GUID_RE } from '@/lib/validators'

export function isAppInventoryReport(reportId: string): boolean {
  return reportId === 'code-apps' || reportId === 'app-builder-apps' || reportId === 'power-apps'
}

export function inventoryAppName(row: Record<string, unknown>): string {
  return typeof row.displayName === 'string' && row.displayName
    ? row.displayName
    : typeof row.appId === 'string' && row.appId ? row.appId : 'Untitled app'
}

export function inventoryQuarantineState(value: unknown): boolean | null {
  if (value === true || value === 1 || value === 'true' || value === '1') return true
  if (value === false || value === 0 || value === 'false' || value === '0') return false
  return null
}

/** Only code apps have a documented player route; App Builder and managed apps use Copilot/share links. */
export function inventoryAppPlayUrl(reportId: string, row: Record<string, unknown>): string | null {
  const isCodeApp = reportId === 'code-apps'
    || (reportId === 'power-apps' && String(row.resourceType ?? '').toLowerCase() === 'microsoft.powerapps/codeapps')
  if (!isCodeApp || inventoryQuarantineState(row.isQuarantined) === true) return null

  const { appId, environmentId, tenantId } = row
  if (typeof appId !== 'string' || !GUID_RE.test(appId)
    || typeof environmentId !== 'string' || !GUID_RE.test(environmentId.replace(/^Default-/i, ''))) {
    return null
  }
  if (tenantId != null && (typeof tenantId !== 'string' || !GUID_RE.test(tenantId))) return null

  // https://learn.microsoft.com/power-apps/developer/code-apps/how-to/embed-iframe
  const url = new URL(`https://apps.powerapps.com/play/e/${encodeURIComponent(environmentId)}/app/${encodeURIComponent(appId)}`)
  if (typeof tenantId === 'string') url.searchParams.set('tenantid', tenantId)
  return url.href
}
