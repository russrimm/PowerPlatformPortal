import { CANDIDATE_STATUSES, CONFIDENCE_LABELS, STATUS_LABELS } from './evaluate'
import type {
  ReclamationFlag,
  ReclamationReport,
  ReclamationRow,
  ReclamationStatus,
  SourceAvailability,
} from './types'

/** Text for people and for CSV. Pure, so the table cells, the export, and the tests share one wording. */

export const FLAG_LABELS: Record<ReclamationFlag, string> = {
  disabled: 'Disabled',
  guest: 'Guest',
  'service-account': 'Service account',
}

export type ReclamationFilter = 'candidates' | 'all' | 'active' | 'undetermined'

export const FILTER_LABELS: Record<ReclamationFilter, string> = {
  candidates: 'Reclaim candidates',
  all: 'All premium license holders',
  active: 'Active in the period',
  undetermined: 'Not determined',
}

export function filterRows(rows: readonly ReclamationRow[], filter: ReclamationFilter): ReclamationRow[] {
  switch (filter) {
    case 'candidates':
      return rows.filter((row) => row.candidate)
    case 'active':
      return rows.filter((row) => row.status === 'active')
    case 'undetermined':
      return rows.filter((row) => row.status === 'unknown' || row.status === 'insufficient-window')
    default:
      return [...rows]
  }
}

export function formatDay(iso: string | null | undefined): string | null {
  if (!iso) return null
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return null
  return new Date(time).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
}

export function formatDays(count: number): string {
  return `${count.toLocaleString('en-US')} day${count === 1 ? '' : 's'}`
}

export function statusLabel(status: ReclamationStatus): string {
  return STATUS_LABELS[status]
}

export function confidenceLabel(row: ReclamationRow): string {
  return row.candidate ? CONFIDENCE_LABELS[row.confidence] : '—'
}

export function isCandidateStatus(status: ReclamationStatus): boolean {
  return CANDIDATE_STATUSES.includes(status)
}

export function licenseNames(row: ReclamationRow): string[] {
  return row.licenses.map((license) => license.productName)
}

function groupNames(row: ReclamationRow): string[] {
  const names: string[] = []
  for (const license of row.licenses) {
    for (const group of license.groups) {
      const name = group.displayName ?? `Group ${group.id.slice(0, 8)}`
      if (!names.includes(name)) names.push(name)
    }
  }
  return names
}

export function licenseSourceText(row: ReclamationRow): string {
  const groups = groupNames(row)
  const suffix = groups.length > 0 ? `: ${groups.join(', ')}` : ''
  switch (row.licenseSource) {
    case 'direct':
      return 'Direct'
    case 'group':
      return `Group${suffix}`
    case 'direct-and-group':
      return `Direct and group${suffix}`
    case 'mixed':
      return `Mixed${suffix}`
    default:
      return 'Unknown'
  }
}

export function powerAppsActivityText(row: ReclamationRow): string {
  if (row.powerAppsActivity === 'unavailable') return 'Not available'
  if (row.powerAppsActivity === 'none-in-window') return 'None in audit data'
  return formatDay(row.lastPowerAppsActivity) ?? 'None in audit data'
}

export const POWER_AUTOMATE_ACTIVITY_TEXT = 'Not measured'

export function signInText(row: ReclamationRow): string {
  if (row.signInState === 'unavailable') return 'Not available'
  if (row.signInState === 'none-recorded') return 'None recorded'
  return formatDay(row.lastSignIn) ?? 'None recorded'
}

export function accountText(row: ReclamationRow): string {
  if (row.accountEnabled === null) return 'Unknown'
  return row.accountEnabled ? 'Enabled' : 'Disabled'
}

export function flagsText(row: ReclamationRow): string {
  return row.flags.map((flag) => FLAG_LABELS[flag]).join(', ')
}

export type SourceTone = 'ok' | 'warning' | 'info'

export interface SourceNote {
  id: 'licenses' | 'sign-in' | 'power-apps' | 'power-automate'
  label: string
  tone: SourceTone
  statusText: string
  detail: string
}

function unavailableText(source: SourceAvailability, needs: { permission: string; license?: string }): string {
  if (source.status === 'available') return ''
  switch (source.reason) {
    case 'permission':
      return `Permission needed: ${needs.permission}.`
    case 'license':
      return needs.license ?? 'A required license is missing.'
    case 'not-configured':
      return 'Not configured for this portal.'
    case 'throttled':
      return 'The service is busy. Refresh in a moment.'
    default:
      return 'The read failed. Refresh to try again.'
  }
}

/** One note per data source, so the page can show what each number rests on and what is missing. */
export function describeSources(report: ReclamationReport): SourceNote[] {
  const { sources, window, days } = report
  const notes: SourceNote[] = []

  notes.push({
    id: 'licenses',
    label: 'License assignments',
    tone: report.complete ? 'ok' : 'warning',
    statusText: report.complete ? 'Read' : 'Partial',
    detail: report.complete
      ? `Microsoft Graph, as of ${formatDay(report.generatedAt) ?? 'now'}. Includes whether each license is assigned directly or by a group.`
      : 'Microsoft Graph. The holder list reached its page or time limit, so counts describe only the holders read.',
  })

  notes.push({
    id: 'sign-in',
    label: 'Last sign-in (any app)',
    tone: sources.signIn.status === 'available' ? 'ok' : 'warning',
    statusText: sources.signIn.status === 'available' ? 'Read' : 'Unavailable',
    detail:
      sources.signIn.status === 'available'
        ? 'Microsoft Entra sign-in activity. It is not specific to Power Platform: no sign-in for longer than the period rules out opening a Power Apps app, but a recent sign-in proves nothing about Power Platform use.'
        : `${unavailableText(sources.signIn, { permission: 'AuditLog.Read.All', license: 'Microsoft Entra ID P1 or P2 is required for sign-in activity.' })} The sign-in column and the no recent sign-in rule are off.`,
  })

  if (sources.powerAppsActivity.status === 'available') {
    const covered = window.coversRequestedPeriod === true
    const span = window.powerAppsWindowDays ?? 0
    const through = formatDay(window.powerAppsIngestedThrough)
    notes.push({
      id: 'power-apps',
      label: 'Power Apps launches',
      tone: covered ? 'ok' : 'warning',
      statusText: covered ? 'Covers the period' : 'Shorter than the period',
      detail:
        `Purview audit records the portal stores, newest launch per user. They span ${formatDays(span)}` +
        `${through ? `, saved through ${through}` : ''}. ` +
        (covered
          ? 'A missing launch inside that span is weak evidence, not proof, because the ingest can have gaps.'
          : `That is less than the ${formatDays(days)} requested, so users with no launch cannot be called inactive on this source.`),
    })
  } else if (sources.powerAppsActivity.reason === 'not-configured') {
    notes.push({
      id: 'power-apps',
      label: 'Power Apps launches',
      tone: 'info',
      statusText: 'Not connected',
      detail:
        'This portal does not store Power Apps launch history, so Power Apps activity shows as not available, not as no activity. Candidates come from disabled accounts and from users with no sign-in of any kind for the period. A recent sign-in does not show Power Platform use, so those users are listed as not determined.',
    })
  } else {
    notes.push({
      id: 'power-apps',
      label: 'Power Apps launches',
      tone: 'warning',
      statusText: 'Unavailable',
      detail: `${unavailableText(sources.powerAppsActivity, { permission: 'audit.view' })} Power Apps activity shows as not available, not as no activity.`,
    })
  }

  notes.push({
    id: 'power-automate',
    label: 'Power Automate runs',
    tone: 'info',
    statusText: 'Not measured',
    detail:
      'Microsoft documents no per-user flow run data that this portal can read, and Purview audit does not record flow runs. Confirm flow use in the Power Platform admin center before reclaiming a Power Automate license.',
  })

  return notes
}

export function adminCenterUserUrl(userId: string): string {
  return `https://admin.microsoft.com/Adminportal/Home#/users/:/UserDetails/${encodeURIComponent(userId)}`
}

export function entraGroupUrl(groupId: string): string {
  return `https://entra.microsoft.com/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Overview/groupId/${encodeURIComponent(groupId)}`
}

export const POWER_PLATFORM_ADMIN_CENTER_URL = 'https://admin.powerplatform.microsoft.com'
export const POWER_APPS_LICENSE_REPORT_DOC_URL = 'https://learn.microsoft.com/power-platform/admin/view-license-consumption-issues'
export const POWER_AUTOMATE_LICENSE_REPORT_DOC_URL = 'https://learn.microsoft.com/power-platform/admin/view-license-consumption-power-automate'
