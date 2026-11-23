import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { NextResponse } from 'next/server'
import { cache1hour } from '@/lib/cache'

// The /en-US/releaseplanner-json endpoint returns Liquid template errors.
// The working source is /en-US/allreleaseplans/ which uses different field names (e.g. "GA date", "Product name").
const UPSTREAM_URL = 'https://releaseplans.microsoft.com/en-US/allreleaseplans/'
// Upstream is paginated at 100 records per page. Cap iterations defensively.
const MAX_PAGES = 50

const POWER_PLATFORM_PRODUCTS = [
  'Power Apps',
  'Power Automate',
  'Power BI',
  'Power Pages',
  'Microsoft Copilot Studio',
]

export interface RecentGAReleaseItem {
  id: string
  productName: string
  title: string
  availabilityDate: string
  url?: string
  description?: string
  investmentArea?: string
  enabledFor?: string
  publicPreviewDate?: string
  gaReleaseWave?: string
}

/** Parse "MM/dd/yyyy" dates returned by the allreleaseplans endpoint. */
function parseMdY(raw: string | undefined): Date | null {
  if (!raw) return null
  const [m, d, y] = raw.split('/')
  if (!m || !d || !y) return null
  const dt = new Date(Number(y), Number(m) - 1, Number(d))
  return isNaN(dt.getTime()) ? null : dt
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const v = record[key]
  if (typeof v === 'string') {
    const t = v.trim()
    return t.length ? t : undefined
  }
  return undefined
}

function normalizeItem(raw: Record<string, unknown>): RecentGAReleaseItem {
  const productName = str(raw, 'Product name') ?? 'Unknown'
  const title = str(raw, 'Feature name') ?? productName
  const releasePlanId = str(raw, 'Release Plan ID')

  return {
    id: releasePlanId ?? `${productName}::${title}`,
    productName,
    title,
    availabilityDate: str(raw, 'GA date') ?? '',
    url: releasePlanId
      ? `https://releaseplans.microsoft.com/en-US/release-plan/${releasePlanId}/`
      : undefined,
    description: str(raw, 'Business value'),
    investmentArea: str(raw, 'Investment area'),
    enabledFor: str(raw, 'Enabled for'),
    publicPreviewDate: str(raw, 'Public preview date'),
    gaReleaseWave: str(raw, 'GA Release Wave'),
  }
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const allResults: unknown[] = []

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const url = page === 1 ? UPSTREAM_URL : `${UPSTREAM_URL}?page=${page}`
      const upstream = await fetch(url, {
        headers: { accept: 'application/json' },
        next: { revalidate: 3600 },
      })

      if (!upstream.ok) {
        return NextResponse.json(
          { error: 'Failed to fetch release plans', status: upstream.status, page },
          { status: 502 },
        )
      }

      const data: unknown = await upstream.json()
      const record = (data ?? {}) as Record<string, unknown>
      const pageResults: unknown[] = Array.isArray(data)
        ? data
        : ((record.results as unknown[]) ?? [])

      allResults.push(...pageResults)

      const morerecords = record.morerecords
      if (morerecords === false || pageResults.length === 0) break
    }

    const now = new Date()
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    const monthFromNow = new Date(now.getFullYear(), now.getMonth() + 1, now.getDate())

    const items: RecentGAReleaseItem[] = []

    for (const raw of allResults) {
      if (typeof raw !== 'object' || raw === null) continue

      const record = raw as Record<string, unknown>
      const productName = str(record, 'Product name') ?? ''

      if (!POWER_PLATFORM_PRODUCTS.some((p) => productName.includes(p))) continue

      const gaDate = parseMdY(str(record, 'GA date'))
      if (!gaDate) continue // no GA date = not a GA item
      if (gaDate < weekAgo || gaDate > monthFromNow) continue

      items.push(normalizeItem(record))
    }

    // Sort by GA date ascending (soonest first)
    items.sort((a, b) => {
      const da = parseMdY(a.availabilityDate)?.getTime() ?? 0
      const db = parseMdY(b.availabilityDate)?.getTime() ?? 0
      return da - db
    })

    return NextResponse.json({
      updatedAt: new Date().toISOString(),
      dateRange: {
        from: weekAgo.toISOString(),
        to: monthFromNow.toISOString(),
      },
      totalCount: items.length,
      items,
    })
  } catch (error) {
    console.error('[release-planner/recent-ga] Failed:', error)
    return NextResponse.json({ error: 'Failed to load recent GA releases' }, { status: 500 })
  }
}
