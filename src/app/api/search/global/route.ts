import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getBapTokenForUser } from '@/lib/graphClient'
import { ROUTES } from '@/lib/route-registry'
import { rankSearchItems, type RankableSearchItem } from '@/lib/searchRanking'
import { unavailableSource, type SourceAvailability } from '@/lib/sourceAvailability'
import { hasPermissionForSession } from '@/lib/rbac'
import { isAreaVisible } from '@/lib/navPermissions'

const QuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  limit: z.coerce.number().int().min(1).max(20).default(6),
})
const EnvironmentPageSchema = z.object({
  value: z.array(z.object({
    name: z.string(),
    location: z.string().nullish(),
    properties: z.object({
      displayName: z.string().nullish(),
      environmentSku: z.string().nullish(),
    }).optional(),
  })),
  nextLink: z.string().min(1).optional(),
  '@odata.nextLink': z.string().min(1).optional(),
})

export const QUICK_ACTIONS = [
  { id: 'pp-environments', label: 'Environments', description: 'Manage environment lifecycle and access', href: '/power-platform/environments' },
  { id: 'pp-agents', label: 'All agents', description: 'Inspect Copilot Studio agents, telemetry, and governance', href: '/power-platform/copilot-studio' },
  { id: 'pp-readiness', label: 'Check deployment readiness', description: 'Analyze solutions and deployment prerequisites', href: '/power-platform/readiness' },
  { id: 'pp-human-review', label: 'Human review requests', description: 'Review connector-risk approval requests', href: '/power-platform/governance/human-review' },
]

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  if (!isAreaVisible('Power Platform', session.user?.navScopes ?? null)) {
    return NextResponse.json({ error: 'Power Platform access required' }, { status: 403 })
  }
  const parsed = QuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid query parameters', details: parsed.error.flatten() }, { status: 400 })
  }
  const { q, limit } = parsed.data
  if (q.length < 2) return NextResponse.json({ query: q, results: [], quickActions: QUICK_ACTIONS })
  const needle = q.toLowerCase()
  const pages: RankableSearchItem[] = Object.entries(ROUTES)
    .filter(([href, config]) => href.startsWith('/power-platform') && config.navigable && !href.includes('['))
    .filter(([href, config]) => `${href} ${config.title}`.toLowerCase().includes(needle))
    .map(([href, config]) => ({ id: href, type: 'page', title: config.title, href, actionLabel: 'Open' }))
  const commands: RankableSearchItem[] = QUICK_ACTIONS
    .filter(action => `${action.label} ${action.description}`.toLowerCase().includes(needle))
    .map(action => ({ id: action.id, type: 'command', title: action.label, subtitle: action.description, href: action.href }))

  let environments: RankableSearchItem[] = []
  let environmentSource: SourceAvailability
  try {
    const token = await getBapTokenForUser()
    const response = await fetch(
      'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01',
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, cache: 'no-store' },
    )
    if (!response.ok) throw Object.assign(new Error('Environment search unavailable'), { status: response.status })
    const data = EnvironmentPageSchema.parse(await response.json())
    const matches = data.value.filter(item => `${item.name} ${item.properties?.displayName ?? ''}`.toLowerCase().includes(needle))
    environments = matches.slice(0, limit).map(item => ({
      id: item.name, type: 'environment', title: item.properties?.displayName || item.name,
      subtitle: [item.properties?.environmentSku, item.location].filter(Boolean).join(' - '),
      href: `/power-platform/environments?search=${encodeURIComponent(item.name)}`,
      actionLabel: 'Open Environments',
    }))
    const limitReached = matches.length > limit || !!data.nextLink || !!data['@odata.nextLink']
    environmentSource = { available: true, complete: !limitReached, limitReached, pagesFetched: 1 }
  } catch (error) {
    console.error('[Power Platform search] Live environment search unavailable:', error)
    environmentSource = unavailableSource(error)
  }
  const candidates = [...pages, ...commands, ...environments]
  const results = rankSearchItems(candidates, q, { canWrite: hasPermissionForSession(session, 'portal.write') }, 50)
  const resultLimitReached = candidates.length > results.length
  return NextResponse.json({
    query: q, results, quickActions: QUICK_ACTIONS,
    counts: { pages: pages.length, commands: commands.length, environments: environments.length, total: results.length },
    availability: {
      complete: environmentSource.available && environmentSource.complete && !resultLimitReached,
      resultLimitReached,
      sources: {
        pages: { available: true, complete: true },
        commands: { available: true, complete: true },
        environments: environmentSource,
      },
    },
  })
}
