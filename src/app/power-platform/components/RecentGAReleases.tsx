'use client'

import { useEffect, useState } from 'react'
import { format, isValid, parse, parseISO } from 'date-fns'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import type { RecentGAReleaseItem } from '@/app/api/power-platform/release-planner/recent-ga/route'

type Response = {
  updatedAt: string
  dateRange: { from: string; to: string }
  totalCount: number
  items: RecentGAReleaseItem[]
}

// Active (selected) pill styles
const PRODUCT_COLORS_ACTIVE: Record<string, string> = {
  'Power Apps': 'bg-portal-accent-purple-bg text-portal-accent-purple-fg ring-portal-accent-purple-border',
  'Power Automate': 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) ring-(--portal-standard-info-fg)/40',
  'Power BI': 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) ring-(--portal-standard-warning-fg)/40',
  'Power Pages': 'bg-portal-accent-teal-bg text-portal-accent-teal-fg ring-portal-accent-teal-border',
  'Microsoft Copilot Studio': 'bg-portal-accent-cyan-bg text-portal-accent-cyan-fg ring-portal-accent-cyan-border',
}

function productColorActive(name: string): string {
  for (const [product, cls] of Object.entries(PRODUCT_COLORS_ACTIVE)) {
    if (name.includes(product)) return cls
  }
  return 'bg-(--portal-standard-border)/50 text-(--portal-standard-text) ring-(--portal-standard-border)'
}

/** Parse both "MM/dd/yyyy" (allreleaseplans) and ISO strings (dateRange fields). */
function parseDate(raw: string): Date | null {
  if (!raw) return null
  // Try MM/dd/yyyy first
  const mdY = parse(raw, 'MM/dd/yyyy', new Date())
  if (isValid(mdY)) return mdY
  // Fallback to ISO
  const iso = parseISO(raw)
  return isValid(iso) ? iso : null
}

function fmtDate(raw: string): string {
  const d = parseDate(raw)
  return d ? format(d, 'MMM d, yyyy') : raw
}

function fmtDateShort(raw: string): string {
  const d = parseDate(raw)
  return d ? format(d, 'MMM d') : raw
}

function isToday(raw: string): boolean {
  const d = parseDate(raw)
  if (!d) return false
  const today = new Date()
  return (
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  )
}

function isPast(raw: string): boolean {
  const d = parseDate(raw)
  return d !== null && d < new Date()
}

const GA_RELEASE_COLUMNS: DataTableColumn<RecentGAReleaseItem>[] = [
  {
    key: 'availabilityDate',
    header: 'GA date',
    width: '7rem',
    className: 'tabular-nums whitespace-nowrap',
    cell: (item) => {
      const past = isPast(item.availabilityDate)
      const today = isToday(item.availabilityDate)
      return (
        <span
          className={`inline-flex items-center gap-1 text-xs font-medium rounded-md px-2 py-0.5 ${
            today
              ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) ring-1 ring-(--portal-standard-success-fg)/30'
              : past
                ? 'text-(--portal-standard-muted)'
                : 'text-(--portal-standard-info-text)'
          }`}
        >
          {today && <span className="h-1.5 w-1.5 rounded-full bg-green-400 animate-pulse" aria-hidden="true" />}
          {fmtDate(item.availabilityDate)}
          {today && <span className="sr-only"> (today)</span>}
        </span>
      )
    },
    exportValue: (item) => item.availabilityDate,
  },
  {
    key: 'title',
    header: 'Feature',
    cell: (item) => (
      <>
        <span className="line-clamp-2 text-sm">{item.title}</span>
        {item.enabledFor && <span className="mt-0.5 block text-xs text-(--portal-standard-muted)">{item.enabledFor}</span>}
      </>
    ),
    exportValue: (item) => item.title,
  },
  {
    key: 'investmentArea',
    header: 'Investment area',
    className: 'hidden sm:table-cell text-xs',
    cell: (item) => item.investmentArea ?? '—',
  },
  {
    key: 'link',
    header: 'Link',
    width: '2.5rem',
    cell: (item) =>
      item.url ? (
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) transition-colors text-sm"
          title="Open on releaseplans.microsoft.com"
        >
          ↗
          <span className="sr-only"> Open {item.title} on releaseplans.microsoft.com</span>
        </a>
      ) : (
        <span className="text-(--portal-standard-muted)">—</span>
      ),
  },
]

export default function RecentGAReleases() {
  const [data, setData] = useState<Response | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(new Set())

  function toggleProduct(product: string) {
    setSelectedProducts(prev => {
      const next = new Set(prev)
      if (next.has(product)) next.delete(product)
      else next.add(product)
      return next
    })
  }

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      setLoading(true)
      setError(null)
      try {
        const res = await fetch('/api/power-platform/release-planner/recent-ga', {
          signal: controller.signal,
        })
        if (!res.ok) {
          setError(`Failed to load (${res.status})`)
          return
        }
        const json = (await res.json()) as Response
        setData(json)
      } catch (e: unknown) {
        if ((e as Error)?.name === 'AbortError') return
        setError('Failed to load recent GA releases')
      } finally {
        setLoading(false)
      }
    }

    load()
    return () => controller.abort()
  }, [])

  if (loading) {
    return (
      <div className="portal-card rounded-3xl border p-6 text-sm text-(--portal-standard-muted) animate-pulse">
        Loading recent GA releases…
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-3xl border border-(--portal-standard-danger-fg)/30 bg-(--portal-standard-danger-bg) p-6 text-sm text-(--portal-standard-danger-text)">
        {error}
      </div>
    )
  }

  if (!data) return null

  if (data.items.length === 0) {
    return (
      <div className="portal-card rounded-3xl border p-6">
        <div className="text-sm text-(--portal-standard-muted)">No Power Platform GA releases in the selected date range.</div>
        <div className="text-xs text-(--portal-standard-muted) mt-1">
          {fmtDate(data.dateRange.from)} – {fmtDate(data.dateRange.to)}
        </div>
      </div>
    )
  }

  // Group by product name
  const byProduct = new Map<string, RecentGAReleaseItem[]>()
  for (const item of data.items) {
    const bucket = byProduct.get(item.productName) ?? []
    bucket.push(item)
    byProduct.set(item.productName, bucket)
  }

  return (
    <section className="w-full max-w-7xl mx-auto mt-6">
      <div className="portal-card rounded-3xl border shadow-sm overflow-hidden">
        {/* Header */}
        <div className="px-6 py-5 border-b border-(--portal-standard-border) flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold text-(--portal-standard-text)">Recent &amp; Upcoming GA Releases</h2>
            <p className="text-sm text-(--portal-standard-muted) mt-0.5">
              Power Platform · General Availability ·{' '}
              <span className="tabular-nums">
                {fmtDateShort(data.dateRange.from)} – {fmtDateShort(data.dateRange.to)}
              </span>
            </p>
          </div>
          <div className="text-right flex-shrink-0">
            <div className="text-xs text-(--portal-standard-muted) tabular-nums">{data.totalCount} releases</div>
            {data.updatedAt && (
              <div className="text-xs text-(--portal-standard-muted) mt-0.5">
                Updated {format(parseISO(data.updatedAt), 'MMM d, h:mm a')}
              </div>
            )}
          </div>
        </div>

        {/* Product pills */}
        <div className="px-6 pt-4 pb-3 flex flex-wrap gap-2">
          {Array.from(byProduct.entries()).map(([product, items]) => {
            const active = selectedProducts.has(product)
            return (
              <button
                key={product}
                type="button"
                onClick={() => toggleProduct(product)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 transition-all ${
                  active
                    ? productColorActive(product)
                    : 'bg-(--portal-standard-surface) text-(--portal-standard-muted) ring-(--portal-standard-border) hover:text-(--portal-standard-text)'
                }`}
              >
                {product}
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${active ? 'bg-black/10 dark:bg-white/20' : 'bg-(--portal-standard-border)/50'}`}>
                  {items.length}
                </span>
              </button>
            )
          })}
        </div>

        {/* Items tables — one per selected product */}
        {selectedProducts.size > 0 && (
          <div className="px-6 pb-6 space-y-4">
            {Array.from(byProduct.entries())
              .filter(([product]) => selectedProducts.has(product))
              .map(([product, items]) => (
              <div key={product}>
                {/* Per-table product label pill */}
                <div className="mb-2">
                  <span className={`inline-flex rounded-full px-3 py-1 text-xs font-medium ring-1 ${productColorActive(product)}`}>
                    {product}
                  </span>
                </div>
                <DataTable
                  caption={`${product} GA releases`}
                  columns={GA_RELEASE_COLUMNS}
                  rows={items}
                  getRowKey={(item) => item.id ?? `${item.productName}::${item.title}`}
                />
              </div>
          ))}
          </div>
        )}
      </div>
    </section>
  )
}
