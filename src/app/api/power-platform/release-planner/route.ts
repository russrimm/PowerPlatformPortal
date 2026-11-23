import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { cache1hour } from '@/lib/cache'

const ReleasePlansResponseSchema = z
  .object({
    totalrecords: z.union([z.string(), z.number()]).optional(),
    morerecords: z.boolean().optional(),
    results: z.array(z.record(z.string(), z.any())),
  })
  .passthrough()

const UPSTREAM_BASE = 'https://releaseplans.microsoft.com/en-US/allreleaseplans/'
// Hard cap so a runaway upstream can't loop us indefinitely. At 100/page this
// covers up to 5,000 records — well above the current ~1.6k corpus.
const MAX_PAGES = 50

export interface ReleasePlannerItemDto {
  id: string
  productId?: string
  releasePlanId?: string
  productName: string
  featureName: string
  investmentArea?: string
  enabledFor?: string
  earlyAccessDate?: string
  publicPreviewDate?: string
  gaDate?: string
  publicPreviewReleaseWave?: string
  gaReleaseWave?: string
  businessValueHtml?: string
  featureDetailsHtml?: string
  geographicAreasDetailsHtml?: string
  lastGitcommitDate?: string
  featureUrl?: string
}

function getString(record: Record<string, unknown>, key: string): string | undefined {
  const v = record[key]
  if (typeof v !== 'string') return undefined
  const trimmed = v.trim()
  return trimmed.length ? trimmed : undefined
}

function normalizeReleasePlanRecord(record: Record<string, unknown>): ReleasePlannerItemDto | null {
  const productName = getString(record, 'Product name')
  const featureName = getString(record, 'Feature name')
  if (!productName || !featureName) return null

  const productId = getString(record, 'ProductId')
  const releasePlanId = getString(record, 'Release Plan ID')

  // Try several field names the upstream API may use for direct links
  const featureUrl =
    getString(record, 'url') ||
    getString(record, 'URL') ||
    getString(record, 'Feature URL') ||
    getString(record, 'Link') ||
    getString(record, 'FeatureUrl') ||
    (releasePlanId
      ? `https://releaseplans.microsoft.com/en-US/release-plan/${releasePlanId}/`
      : undefined)

  return {
    id: releasePlanId || `${productName}::${featureName}`,
    productId,
    releasePlanId,
    productName,
    featureName,
    investmentArea: getString(record, 'Investment area'),
    enabledFor: getString(record, 'Enabled for'),
    earlyAccessDate: getString(record, 'Early access date'),
    publicPreviewDate: getString(record, 'Public preview date'),
    gaDate: getString(record, 'GA date'),
    publicPreviewReleaseWave: getString(record, 'Public Preview Release Wave'),
    gaReleaseWave: getString(record, 'GA Release Wave'),
    businessValueHtml: getString(record, 'Business value'),
    featureDetailsHtml: getString(record, 'Feature details'),
    geographicAreasDetailsHtml: getString(record, 'GeographicAreasDetails'),
    lastGitcommitDate: getString(record, 'Last Gitcommit date'),
    featureUrl,
  }
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const allResults: Record<string, unknown>[] = []
    let totalRecords: string | number | undefined

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const url = page === 1 ? UPSTREAM_BASE : `${UPSTREAM_BASE}?page=${page}`
      const upstream = await fetch(url, {
        headers: { accept: 'application/json' },
        next: { revalidate: 60 * 60 }, // 1 hour
      })

      if (!upstream.ok) {
        return NextResponse.json(
          {
            error: 'Failed to fetch release plans',
            status: upstream.status,
            page,
          },
          { status: 502 }
        )
      }

      const raw = await upstream.json()
      const parsed = ReleasePlansResponseSchema.safeParse(raw)
      if (!parsed.success) {
        return NextResponse.json(
          { error: 'Invalid release plans payload', page },
          { status: 502 }
        )
      }

      if (page === 1) totalRecords = parsed.data.totalrecords
      allResults.push(...parsed.data.results)

      // Stop when upstream signals no more pages, or when an empty page is
      // returned (defensive guard in case `morerecords` is missing).
      if (parsed.data.morerecords === false || parsed.data.results.length === 0) {
        break
      }
    }

    const items: ReleasePlannerItemDto[] = []
    for (const record of allResults) {
      const normalized = normalizeReleasePlanRecord(record)
      if (normalized) items.push(normalized)
    }

    return NextResponse.json({
      updatedAt: new Date().toISOString(),
      totalRecords,
      items,
    })
  } catch (error) {
    console.error('[release-planner] Failed:', error)
    return NextResponse.json({ error: 'Failed to load release plans' }, { status: 500 })
  }
}
