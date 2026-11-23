import 'server-only'
import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { verifyAuth } from '@/lib/api-auth'

// Power Platform service names as reported by Microsoft Graph
const POWER_PLATFORM_SERVICES = [
  'power apps',
  'power automate',
  'power bi',
  'power virtual agents',
  'copilot studio',
  'power pages',
  'power platform',
  'dataverse',
  'common data service',
]

function isPowerPlatformService(serviceName: string): boolean {
  const lower = serviceName.toLowerCase()
  return POWER_PLATFORM_SERVICES.some((s) => lower.includes(s))
}

function toSeverity(classification: string, status: string): string {
  if (classification?.toLowerCase() === 'incident') {
    if (status?.toLowerCase() === 'serviceinterruption') return 'critical'
    return 'high'
  }
  if (classification?.toLowerCase() === 'advisory') return 'medium'
  return 'low'
}

function toStatus(status: string): string {
  const map: Record<string, string> = {
    serviceDegradation: 'Investigating',
    serviceInterruption: 'Identified',
    serviceRestored: 'Resolved',
    serviceOperational: 'Resolved',
    extendedRecovery: 'Monitoring',
    falsePositive: 'Resolved',
    investigationSuspended: 'Investigating',
    postIncidentReviewPublished: 'Resolved',
  }
  return map[status] || status || 'Investigating'
}

interface GraphIssue {
  id: string
  title?: string
  impactDescription?: string
  status?: string
  classification?: string
  service?: string
  startDateTime?: string
  lastModifiedDateTime?: string
  endDateTime?: string
  [key: string]: unknown
}

export interface KnownIssue {
  id: string
  title: string
  description: string
  status: string
  severity: string
  impactedServices: string[]
  publishedDate: string
  lastUpdated: string
  resolution?: string
  workaround?: string
  [key: string]: unknown
}

export interface KnownIssuesResult {
  value: KnownIssue[]
  '@odata.count'?: number
  message?: string
}

export async function fetchPowerPlatformKnownIssues(): Promise<KnownIssuesResult> {
  try {
    // Delegated token, so scope per caller even though service announcement
    // content does not vary by identity — defense in depth per cache.ts policy.
    const session = await verifyAuth()
    return await cache10min(scopeCacheKey('power-platform:known-issues', session), async () => {
      const token = await getDelegatedGraphToken()

      const url =
        'https://graph.microsoft.com/v1.0/admin/serviceAnnouncement/issues' +
        '?$select=id,title,impactDescription,status,classification,service,startDateTime,lastModifiedDateTime,endDateTime' +
        '&$top=100'

      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      })

      if (!res.ok) {
        const text = await res.text()
        throw new Error(`Graph API error ${res.status}: ${text}`)
      }

      const json = await res.json()
      const allIssues: GraphIssue[] = json.value ?? []

      const ppIssues = allIssues
        .filter((issue) => isPowerPlatformService(issue.service ?? ''))
        .map((issue) => {
          const title = issue.title ?? 'Untitled Issue'
          // Graph's impactDescription often starts with the title verbatim — strip it to avoid duplication.
          // Only strip if the result is meaningfully different (not empty).
          const raw = issue.impactDescription ?? ''
          let description = raw
          if (raw.toLowerCase().startsWith(title.toLowerCase())) {
            const stripped = raw.slice(title.length).replace(/^[\s:–—-]+/, '').trim()
            description = stripped.length > 20 ? stripped : raw
          }
          return {
            id: issue.id,
            title,
            description,
            status: toStatus(issue.status ?? ''),
            severity: toSeverity(issue.classification ?? '', issue.status ?? ''),
            impactedServices: issue.service ? [issue.service] : [],
            publishedDate: issue.startDateTime ?? '',
            lastUpdated: issue.lastModifiedDateTime ?? issue.startDateTime ?? '',
            resolution: undefined as string | undefined,
            workaround: undefined as string | undefined,
          }
        })
      return { value: ppIssues, '@odata.count': ppIssues.length }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error'
    console.error('[power-platform/known-issues] Error:', message)

    if (message.includes('403') || message.includes('401') || message.includes('insufficient')) {
      return {
        value: [],
        message:
          'Power Platform known issues are not available via API with the current permissions. ' +
          'Visit the Power Platform admin center for current service health.',
      }
    }

    throw error
  }
}
