'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import DOMPurify from 'isomorphic-dompurify'
import { addDays, compareDesc, format, isValid, parse, startOfToday, subDays } from 'date-fns'
import { XMarkIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

type ReleasePlannerItem = {
  id: string
  productName: string
  featureName: string
  publicPreviewDate?: string
  gaDate?: string
  earlyAccessDate?: string
  investmentArea?: string
  enabledFor?: string
  publicPreviewReleaseWave?: string
  gaReleaseWave?: string
  businessValueHtml?: string
  featureDetailsHtml?: string
  geographicAreasDetailsHtml?: string
  lastGitcommitDate?: string
  featureUrl?: string
}

type ReleasePlannerResponse = {
  updatedAt: string
  totalRecords?: string | number
  items: ReleasePlannerItem[]
}

type ActiveView = 'upcoming' | 'thisweek' | 'historical' | 'summary'

const EXCLUDED_PRODUCT_NAMES = new Set(['finance and operations cross-app capabilities'])

function parseReleasePlansDate(raw?: string): Date | null {
  if (!raw) return null
  const d = parse(raw, 'MM/dd/yyyy', new Date())
  return isValid(d) ? d : null
}

function formatDateOrDash(raw?: string): string {
  const d = parseReleasePlansDate(raw)
  if (!d) return '—'
  return format(d, 'MMM d, yyyy')
}

function sanitizeReleaseHtml(html?: string): string {
  if (!html) return ''
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'a', 'br', 'p', 'ul', 'ol', 'li', 'span', 'u', 'blockquote', 'code'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'data-linktype'],
    // Explicit scheme allowlist — DOMPurify already filters `javascript:` /
    // `vbscript:` / `data:` but pinning it defense-in-depth guards against
    // regressions if the sanitizer profile ever widens (OWASP A03).
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
  })
  // Force safe rel/target on every anchor so a compromised release-plan feed
  // cannot execute a reverse-tabnabbing attack via `target=_blank` without
  // `rel=noopener`. Done after sanitization to override any attacker-supplied
  // attribute value that DOMPurify allowed through.
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') return clean
  try {
    const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html')
    doc.querySelectorAll('a[href]').forEach((a) => {
      a.setAttribute('rel', 'noopener noreferrer')
      a.setAttribute('target', '_blank')
    })
    return doc.body.firstElementChild?.innerHTML ?? clean
  } catch {
    return clean
  }
}

function isWithinOneWeek(item: ReleasePlannerItem, today: Date): boolean {
  const weekAgo = subDays(today, 7)
  const weekAhead = addDays(today, 7)
  const dates = [item.publicPreviewDate, item.gaDate, item.earlyAccessDate]
    .map((d) => parseReleasePlansDate(d))
    .filter((d): d is Date => d !== null)
  return dates.some((d) => d >= weekAgo && d <= weekAhead)
}

export default function ReleasePlanner() {
  const [data, setData] = useState<ReleasePlannerResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeViews, setActiveViews] = useState<Set<ActiveView>>(new Set<ActiveView>(['upcoming']))

  function handleTabClick(id: ActiveView) {
    if (id === 'upcoming' || id === 'historical') {
      // These views are exclusive — clicking one clears all others
      setActiveViews(new Set([id]))
    } else {
      // 'thisweek' and 'summary' can be combined with each other
      setActiveViews((prev) => {
        const next = new Set(prev)
        if (next.has(id)) {
          next.delete(id)
          // Don't allow an empty selection — revert
          if (next.size === 0) return prev
        } else {
          next.delete('upcoming')
          next.delete('historical')
          next.add(id)
        }
        return next
      })
    }
  }
  const [showDynamics, setShowDynamics] = useState(false)
  const [selectedProducts, setSelectedProducts] = useState<string[]>([])
  const [selectedItem, setSelectedItem] = useState<ReleasePlannerItem | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      setLoading(true)
      setError(null)

      try {
        const res = await fetch('/api/power-platform/release-planner', {
          signal: controller.signal,
          headers: {
            accept: 'application/json',
          },
        })

        if (!res.ok) {
          setError(`Failed to load release plans (${res.status})`)
          setData(null)
          return
        }

        const json = (await res.json()) as ReleasePlannerResponse
        setData(json)
      } catch (e: any) {
        if (e?.name === 'AbortError') return
        setError('Failed to load release plans')
        setData(null)
      } finally {
        setLoading(false)
      }
    }

    load()
    return () => controller.abort()
  }, [])

  // Close modal on Escape key
  useEffect(() => {
    if (!selectedItem) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedItem(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedItem])

  // Lock body scroll when modal is open
  useEffect(() => {
    if (selectedItem) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
    }
    return () => {
      document.body.style.overflow = ''
    }
  }, [selectedItem])

  const { upcomingByProduct, historicalByProduct, thisWeekByProduct, upcomingCount, historicalCount, thisWeekCount, productNames } =
    useMemo(() => {
      const raw = data?.items ?? []
      const today = startOfToday()

      const upcoming = new Map<string, ReleasePlannerItem[]>()
      const historical = new Map<string, ReleasePlannerItem[]>()
      const thisWeek = new Map<string, ReleasePlannerItem[]>()

      let upcomingTotal = 0
      let historicalTotal = 0
      let thisWeekTotal = 0

      for (const item of raw) {
        // Requirement: only display items that have a GA date.
        const ga = parseReleasePlansDate(item.gaDate)
        if (!ga) continue

        const normalizedProductName = (item.productName || '').trim().toLowerCase()
        if (EXCLUDED_PRODUCT_NAMES.has(normalizedProductName)) continue

        const productKey = (item.productName || 'Unknown product').trim() || 'Unknown product'

        // Upcoming / historical split based on GA date
        const bucket = ga >= today ? upcoming : historical
        const arr = bucket.get(productKey) ?? []
        arr.push(item)
        bucket.set(productKey, arr)

        if (ga >= today) upcomingTotal += 1
        else historicalTotal += 1

        // This week: any date field within ±7 days
        if (isWithinOneWeek(item, today)) {
          const twArr = thisWeek.get(productKey) ?? []
          twArr.push(item)
          thisWeek.set(productKey, twArr)
          thisWeekTotal += 1
        }
      }

      // Sort upcoming ascending (soonest first)
      for (const arr of upcoming.values()) {
        arr.sort((a, b) => {
          const da = parseReleasePlansDate(a.gaDate)?.getTime() ?? 0
          const db = parseReleasePlansDate(b.gaDate)?.getTime() ?? 0
          return da - db
        })
      }

      // Sort historical descending (most recent first)
      for (const arr of historical.values()) {
        arr.sort((a, b) => {
          const da = parseReleasePlansDate(a.gaDate)?.getTime() ?? 0
          const db = parseReleasePlansDate(b.gaDate)?.getTime() ?? 0
          return compareDesc(da, db)
        })
      }

      // Sort this-week by closest date to today
      for (const arr of thisWeek.values()) {
        arr.sort((a, b) => {
          const todayMs = startOfToday().getTime()
          const nearestMs = (item: ReleasePlannerItem) => {
            const dates = [item.publicPreviewDate, item.gaDate, item.earlyAccessDate]
              .map((d) => parseReleasePlansDate(d))
              .filter((d): d is Date => d !== null)
            if (dates.length === 0) return Infinity
            return Math.min(...dates.map((d) => Math.abs(d.getTime() - todayMs)))
          }
          return nearestMs(a) - nearestMs(b)
        })
      }

      const sortProducts = (m: Map<string, ReleasePlannerItem[]>) =>
        Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]))

      const upcomingSorted = sortProducts(upcoming)
      const historicalSorted = sortProducts(historical)
      const thisWeekSorted = sortProducts(thisWeek)

      const productNamesSorted = Array.from(
        new Set([...upcomingSorted.map(([n]) => n), ...historicalSorted.map(([n]) => n)])
      ).sort((a, b) => a.localeCompare(b))

      return {
        upcomingByProduct: upcomingSorted,
        historicalByProduct: historicalSorted,
        thisWeekByProduct: thisWeekSorted,
        upcomingCount: upcomingTotal,
        historicalCount: historicalTotal,
        thisWeekCount: thisWeekTotal,
        productNames: productNamesSorted,
      }
    }, [data])

  const DYNAMICS_PRODUCTS = new Set(['microsoft 365 copilot for sales'])

  const applyProductFilter = useCallback(
    (groups: [string, ReleasePlannerItem[]][]) => {
      let filtered = groups
      if (!showDynamics) {
        filtered = filtered.filter(([name]) => {
          const lower = name.toLowerCase()
          return !lower.includes('dynamics') && !DYNAMICS_PRODUCTS.has(lower)
        })
      }
      if (selectedProducts.length > 0) {
        const selected = new Set(selectedProducts)
        filtered = filtered.filter(([name]) => selected.has(name))
      }
      return filtered
    },
    [selectedProducts, showDynamics]
  )

  const filteredUpcomingByProduct = useMemo(() => applyProductFilter(upcomingByProduct), [applyProductFilter, upcomingByProduct])
  const filteredHistoricalByProduct = useMemo(() => applyProductFilter(historicalByProduct), [applyProductFilter, historicalByProduct])
  const filteredThisWeekByProduct = useMemo(() => applyProductFilter(thisWeekByProduct), [applyProductFilter, thisWeekByProduct])

  // Summary: all items (upcoming + historical) merged by product, sorted by GA date ascending
  // Only includes items whose GA date is within the past 7 days or in the future
  const filteredSummaryByProduct = useMemo(() => {
    const oneWeekAgo = new Date()
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7)
    const cutoff = oneWeekAgo.getTime()

    const merged = new Map<string, ReleasePlannerItem[]>()
    for (const [product, items] of [...filteredUpcomingByProduct, ...filteredHistoricalByProduct]) {
      const existing = merged.get(product) ?? []
      merged.set(product, [...existing, ...items])
    }
    return Array.from(merged.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([product, items]): [string, ReleasePlannerItem[]] => [
        product,
        [...items]
          .filter(item => {
            const d = parseReleasePlansDate(item.gaDate)
            return d !== null && d.getTime() >= cutoff
          })
          .sort((a, b) => {
            const da = parseReleasePlansDate(a.gaDate)?.getTime() ?? 0
            const db = parseReleasePlansDate(b.gaDate)?.getTime() ?? 0
            return da - db
          }),
      ])
      .filter(([, items]) => items.length > 0)
  }, [filteredUpcomingByProduct, filteredHistoricalByProduct])

  const displayedUpcomingCount = useMemo(
    () => filteredUpcomingByProduct.reduce((s, [, i]) => s + i.length, 0),
    [filteredUpcomingByProduct]
  )
  const displayedHistoricalCount = useMemo(
    () => filteredHistoricalByProduct.reduce((s, [, i]) => s + i.length, 0),
    [filteredHistoricalByProduct]
  )
  const displayedThisWeekCount = useMemo(
    () => filteredThisWeekByProduct.reduce((s, [, i]) => s + i.length, 0),
    [filteredThisWeekByProduct]
  )
  const displayedSummaryCount = useMemo(
    () => filteredSummaryByProduct.reduce((s, [, i]) => s + i.length, 0),
    [filteredSummaryByProduct]
  )

  // Combined This Week + Summary: items with GA date in [today-7 days, today+30 days]
  const filteredThisWeekSummaryByProduct = useMemo(() => {
    const today = startOfToday()
    const cutoffStart = subDays(today, 7).getTime()
    const cutoffEnd = addDays(today, 30).getTime()
    const merged = new Map<string, ReleasePlannerItem[]>()
    for (const [product, items] of [...filteredUpcomingByProduct, ...filteredHistoricalByProduct]) {
      const existing = merged.get(product) ?? []
      merged.set(product, [...existing, ...items])
    }
    return Array.from(merged.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([product, items]): [string, ReleasePlannerItem[]] => [
        product,
        [...items]
          .filter((item) => {
            const d = parseReleasePlansDate(item.gaDate)
            return d !== null && d.getTime() >= cutoffStart && d.getTime() <= cutoffEnd
          })
          .sort((a, b) => {
            const da = parseReleasePlansDate(a.gaDate)?.getTime() ?? 0
            const db = parseReleasePlansDate(b.gaDate)?.getTime() ?? 0
            return da - db
          }),
      ])
      .filter(([, items]) => items.length > 0)
  }, [filteredUpcomingByProduct, filteredHistoricalByProduct])

  const displayedThisWeekSummaryCount = useMemo(
    () => filteredThisWeekSummaryByProduct.reduce((s, [, i]) => s + i.length, 0),
    [filteredThisWeekSummaryByProduct]
  )

  const isCombinedWeekSummary = activeViews.has('thisweek') && activeViews.has('summary')

  const activeSummaryData = isCombinedWeekSummary ? filteredThisWeekSummaryByProduct : filteredSummaryByProduct

  const activeGroups = isCombinedWeekSummary
    ? filteredThisWeekSummaryByProduct
    : activeViews.has('upcoming')
      ? filteredUpcomingByProduct
      : activeViews.has('historical')
        ? filteredHistoricalByProduct
        : activeViews.has('summary')
          ? filteredSummaryByProduct
          : filteredThisWeekByProduct

  const activeCount = isCombinedWeekSummary
    ? displayedThisWeekSummaryCount
    : activeViews.has('upcoming')
      ? displayedUpcomingCount
      : activeViews.has('historical')
        ? displayedHistoricalCount
        : activeViews.has('summary')
          ? displayedSummaryCount
          : displayedThisWeekCount

  const showSummaryLayout = activeViews.has('summary') || isCombinedWeekSummary

  const exportToXlsx = useCallback(async () => {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    wb.creator = 'Portal 360°'
    wb.created = new Date()
    const ws = wb.addWorksheet('Release Plans', {
      views: [{ state: 'frozen', ySplit: 1 }],
    })

    const columns = [
      { header: 'Product', key: 'product', width: 24 },
      { header: 'Feature', key: 'feature', width: 60 },
      { header: 'Investment area', key: 'investmentArea', width: 28 },
      { header: 'Early access', key: 'earlyAccess', width: 16 },
      { header: 'Public preview', key: 'publicPreview', width: 16 },
      { header: 'GA date', key: 'gaDate', width: 16 },
      { header: 'Enabled For', key: 'enabledFor', width: 22 },
      { header: 'Link', key: 'link', width: 50 },
    ] as const
    ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width }))

    // Header styling
    const headerRow = ws.getRow(1)
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    }
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' }
    headerRow.height = 22

    for (const [productName, items] of activeGroups) {
      for (const item of items) {
        const row = ws.addRow({
          product: productName,
          feature: item.featureName,
          investmentArea: item.investmentArea || '',
          earlyAccess: formatDateOrDash(item.earlyAccessDate),
          publicPreview: formatDateOrDash(item.publicPreviewDate),
          gaDate: formatDateOrDash(item.gaDate),
          enabledFor: item.enabledFor || '',
          link: item.featureUrl || '',
        })

        if (item.featureUrl) {
          const linkCell = row.getCell('link')
          linkCell.value = { text: item.featureUrl, hyperlink: item.featureUrl }
          linkCell.font = { color: { argb: 'FF1D4ED8' }, underline: true }
        }
      }
    }

    // AutoFilter across the populated table
    ws.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    }

    // Wrap text in long columns
    ws.getColumn('feature').alignment = { wrapText: true, vertical: 'top' }
    ws.getColumn('investmentArea').alignment = { wrapText: true, vertical: 'top' }

    const buffer = await wb.xlsx.writeBuffer()
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `release-plans-${format(new Date(), 'yyyy-MM-dd')}.xlsx`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }, [activeGroups])

  const selectedProductsLabel = useMemo(() => {
    if (selectedProducts.length === 0) return 'All products'
    if (selectedProducts.length === 1) return selectedProducts[0]
    return `${selectedProducts.length} products`
  }, [selectedProducts])

  const toggleProduct = (name: string) => {
    setSelectedProducts((prev) => (prev.includes(name) ? prev.filter((p) => p !== name) : [...prev, name]))
  }

  const updatedAtLabel = useMemo(() => {
    if (!data?.updatedAt) return null
    const d = new Date(data.updatedAt)
    if (!isValid(d)) return null
    return format(d, 'MMM d, yyyy h:mm a')
  }, [data?.updatedAt])

  const groupItemsByArea = (items: ReleasePlannerItem[]) => {
    const areas = new Map<string, ReleasePlannerItem[]>()

    for (const item of items) {
      const key = (item.investmentArea || 'Unspecified area').trim() || 'Unspecified area'
      const bucket = areas.get(key) ?? []
      bucket.push(item)
      areas.set(key, bucket)
    }

    return Array.from(areas.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  }

  // Each release item is a button that opens the detail modal
  const renderReleaseItems = (items: ReleasePlannerItem[]) =>
    items.map((item) => (
      <button
        key={item.id}
        type="button"
        onClick={() => setSelectedItem(item)}
        className="w-full text-left rounded-2xl border border-(--portal-standard-border) bg-(--portal-standard-surface) hover:bg-black/5 dark:hover:bg-white/10 hover:border-(--portal-standard-info-fg) transition-all cursor-pointer px-4 py-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 h-6 w-6 flex-shrink-0 flex items-center justify-center rounded-md bg-(--portal-standard-border)/50 ring-1 ring-(--portal-standard-border) text-(--portal-standard-muted)">
            <span className="text-xs">›</span>
          </div>
          <div className="min-w-0 flex-1">
            <span className="text-sm font-semibold text-(--portal-standard-text) line-clamp-2">{item.featureName}</span>
            <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-lg bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-2 py-1">
                <div className="text-(--portal-standard-muted)">Preview</div>
                <div className="text-(--portal-standard-muted)">{formatDateOrDash(item.publicPreviewDate)}</div>
              </div>
              <div className="rounded-lg bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-2 py-1">
                <div className="text-(--portal-standard-muted)">GA</div>
                <div className="text-(--portal-standard-muted)">{formatDateOrDash(item.gaDate)}</div>
              </div>
              <div className="rounded-lg bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-2 py-1">
                <div className="text-(--portal-standard-muted)">Early access</div>
                <div className="text-(--portal-standard-muted)">{formatDateOrDash(item.earlyAccessDate)}</div>
              </div>
              <div className="rounded-lg bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-2 py-1">
                <div className="text-(--portal-standard-muted)">Area</div>
                <div className="text-(--portal-standard-muted) truncate" title={item.investmentArea || ''}>
                  {item.investmentArea || '—'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </button>
    ))

  const renderProductGroups = (groups: [string, ReleasePlannerItem[]][]) =>
    groups.map(([productName, productItems]) => {
      const areaGroups = groupItemsByArea(productItems)
      return (
        <details key={productName} className="rounded-2xl border border-(--portal-standard-border) bg-(--portal-standard-surface)">
          <summary className="cursor-pointer list-none px-4 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs text-(--portal-standard-muted)">▸</span>
              <span className="text-sm font-semibold text-(--portal-standard-text) truncate">{productName}</span>
            </div>
            <div className="text-xs text-(--portal-standard-muted)">
              {areaGroups.length} areas · {productItems.length} items
            </div>
          </summary>
          <div className="px-4 pb-4 pt-1 space-y-4">
            {areaGroups.map(([areaName, areaItems]) => (
              <details key={`${productName}-${areaName}`} className="rounded-2xl border border-(--portal-standard-border) bg-(--portal-standard-surface)">
                <summary className="cursor-pointer list-none px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-(--portal-standard-muted)">▸</span>
                    <span className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">{areaName}</span>
                  </div>
                  <div className="text-xs text-(--portal-standard-muted)">{areaItems.length} items</div>
                </summary>
                <div className="px-4 pb-4 pt-1 space-y-3">{renderReleaseItems(areaItems)}</div>
              </details>
            ))}
          </div>
        </details>
      )
    })

  // ---- Summary view ----
  const renderSummaryView = () => {
    const summaryColumns: DataTableColumn<ReleasePlannerItem>[] = [
      {
        key: 'featureName',
        header: 'Feature',
        cell: (item) => (
          <button
            type="button"
            onClick={() => setSelectedItem(item)}
            className="text-left hover:text-(--portal-standard-text) hover:underline transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) rounded"
          >
            {item.featureName}
          </button>
        ),
        exportValue: (item) => item.featureName,
      },
      {
        key: 'gaDate',
        header: 'GA date',
        width: '8rem',
        className: 'tabular-nums whitespace-nowrap',
        cell: (item) => formatDateOrDash(item.gaDate),
      },
      {
        key: 'link',
        header: 'Link',
        width: '3rem',
        cell: (item) =>
          item.featureUrl ? (
            <a
              href={item.featureUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) text-xs transition-colors"
              title="Open on releaseplans.microsoft.com"
            >
              ↗
              <span className="sr-only"> Open {item.featureName} on releaseplans.microsoft.com</span>
            </a>
          ) : (
            <span className="text-(--portal-standard-muted)">—</span>
          ),
      },
    ]

    return (
      <div className="space-y-8">
        {activeSummaryData.map(([productName, items]) => (
          <div key={productName}>
            <h3 className="text-base font-semibold text-(--portal-standard-text) mb-3 pb-2 border-b border-(--portal-standard-border)">{productName}</h3>
            <DataTable
              caption={`${productName} release summary`}
              columns={summaryColumns}
              rows={items}
              getRowKey={(item) => item.id}
            />
          </div>
        ))}
      </div>
    )
  }

  // ---- Detail modal ----
  const renderModal = () => {
    if (!selectedItem) return null
    const item = selectedItem
    const businessValue = sanitizeReleaseHtml(item.businessValueHtml)
    const featureDetails = sanitizeReleaseHtml(item.featureDetailsHtml)
    const geo = sanitizeReleaseHtml(item.geographicAreasDetailsHtml)

    return (
      <Dialog open={selectedItem !== null} onOpenChange={(open) => { if (!open) setSelectedItem(null) }}>
        <DialogContent
          unstyled
          showClose={false}
          aria-describedby={undefined}
          className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-3xl border border-(--portal-standard-border) bg-(--portal-standard-surface) ring-1 ring-(--portal-standard-border) shadow-2xl overflow-hidden"
        >
          {/* Modal header */}
          <div className="flex items-start justify-between gap-4 px-7 py-5 border-b border-(--portal-standard-border) flex-shrink-0">
            <div className="min-w-0">
              <div className="text-[11px] font-medium uppercase tracking-wider text-(--portal-standard-muted) mb-1">
                {item.productName}
                {item.investmentArea ? ` · ${item.investmentArea}` : ''}
              </div>
              <DialogTitle className="text-lg font-semibold text-(--portal-standard-text) leading-snug">{item.featureName}</DialogTitle>
            </div>
            <button
              type="button"
              onClick={() => setSelectedItem(null)}
              className="flex-shrink-0 mt-0.5 rounded-lg p-1.5 text-(--portal-standard-muted) hover:text-(--portal-standard-text) hover:bg-black/5 dark:hover:bg-white/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
              aria-label="Close"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>

          {/* Date grid */}
          <div className="px-7 py-4 border-b border-(--portal-standard-border) flex-shrink-0">
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-4 py-3">
                <div className="text-(--portal-standard-muted) mb-1">Preview</div>
                <div className="text-(--portal-standard-text) text-sm font-medium">{formatDateOrDash(item.publicPreviewDate)}</div>
                {item.publicPreviewReleaseWave && <div className="text-(--portal-standard-muted) mt-1">{item.publicPreviewReleaseWave}</div>}
              </div>
              <div className="rounded-xl bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-4 py-3">
                <div className="text-(--portal-standard-muted) mb-1">GA</div>
                <div className="text-(--portal-standard-text) text-sm font-medium">{formatDateOrDash(item.gaDate)}</div>
                {item.gaReleaseWave && <div className="text-(--portal-standard-muted) mt-1">{item.gaReleaseWave}</div>}
              </div>
              <div className="rounded-xl bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-4 py-3">
                <div className="text-(--portal-standard-muted) mb-1">Early access</div>
                <div className="text-(--portal-standard-text) text-sm font-medium">{formatDateOrDash(item.earlyAccessDate)}</div>
              </div>
            </div>
            {item.enabledFor && (
              <div className="mt-3 rounded-xl bg-(--portal-standard-border)/40 ring-1 ring-(--portal-standard-border) px-4 py-2.5 text-xs">
                <span className="text-(--portal-standard-muted)">Enabled for: </span>
                <span className="text-(--portal-standard-muted)">{item.enabledFor}</span>
              </div>
            )}
          </div>

          {/* Scrollable body */}
          <div className="flex-1 overflow-y-auto px-7 py-5 space-y-5">
            {businessValue && (
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-(--portal-standard-muted) mb-2">Business value</div>
                <div className="prose dark:prose-invert prose-sm max-w-none text-(--portal-standard-text)">
                  <div dangerouslySetInnerHTML={{ __html: businessValue }} />
                </div>
              </div>
            )}

            {featureDetails && (
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-(--portal-standard-muted) mb-2">Feature details</div>
                <div className="prose dark:prose-invert prose-sm max-w-none text-(--portal-standard-text)">
                  <div dangerouslySetInnerHTML={{ __html: featureDetails }} />
                </div>
              </div>
            )}

            {geo && (
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-(--portal-standard-muted) mb-2">Geographic availability</div>
                <div className="prose dark:prose-invert prose-sm max-w-none text-(--portal-standard-text)">
                  <div dangerouslySetInnerHTML={{ __html: geo }} />
                </div>
              </div>
            )}

            {item.lastGitcommitDate && <div className="text-xs text-(--portal-standard-muted)">Last updated: {item.lastGitcommitDate}</div>}

            {!businessValue && !featureDetails && !geo && (
              <div className="text-sm text-(--portal-standard-muted)">No additional details available for this feature.</div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  const TABS: { id: ActiveView; label: string; count: number }[] = [
    { id: 'upcoming', label: 'Upcoming', count: displayedUpcomingCount },
    { id: 'thisweek', label: 'This Week', count: isCombinedWeekSummary ? displayedThisWeekSummaryCount : displayedThisWeekCount },
    { id: 'historical', label: 'Historical', count: displayedHistoricalCount },
    { id: 'summary', label: 'Summary', count: isCombinedWeekSummary ? displayedThisWeekSummaryCount : displayedSummaryCount },
  ]

  const today = startOfToday()
  const weekAgoLabel = format(subDays(today, 7), 'MMM d')
  const weekAheadLabel = format(addDays(today, 7), 'MMM d, yyyy')

  return (
    <>
      <section className="w-full max-w-7xl mx-auto mt-10">
        <div className="portal-card rounded-3xl border shadow-sm overflow-hidden">
          {/* Section header */}
          <div className="px-6 py-5 border-b border-(--portal-standard-border) flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-semibold text-(--portal-standard-text)">Release Planner</h2>
              <p className="text-sm text-(--portal-standard-muted)">Upcoming and recent roadmap items from releaseplans.microsoft.com</p>
            </div>
            <div className="text-right flex-shrink-0">
              {updatedAtLabel && <div className="text-xs text-(--portal-standard-muted)">Updated {updatedAtLabel}</div>}
              <div className="text-xs text-(--portal-standard-muted)">Total with GA date: {upcomingCount + historicalCount}</div>
            </div>
          </div>

          <div className="px-6 py-5">
            {/* Controls */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-5">
              <label className="inline-flex items-center gap-2 text-sm text-(--portal-standard-muted) select-none">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-(--portal-standard-border) bg-(--portal-standard-border)/40"
                  checked={showDynamics}
                  onChange={(e) => setShowDynamics(e.target.checked)}
                />
                Show Dynamics
              </label>

              <div className="flex items-center gap-2 text-sm text-(--portal-standard-muted)">
                <span className="text-(--portal-standard-muted)">Product</span>
                <details className="relative">
                  <summary className="cursor-pointer list-none rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-sm text-(--portal-standard-text) ring-1 ring-(--portal-standard-border) hover:bg-black/5 dark:hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)">
                    <span className="inline-flex items-center gap-2">
                      <span className="truncate max-w-[16rem]" title={selectedProductsLabel}>
                        {selectedProductsLabel}
                      </span>
                      <span className="text-(--portal-standard-muted)">▾</span>
                    </span>
                  </summary>

                  <div className="absolute z-20 mt-2 w-[22rem] max-w-[calc(100vw-3rem)] rounded-xl border border-(--portal-standard-border) bg-(--portal-standard-surface) ring-1 ring-(--portal-standard-border) shadow-lg overflow-hidden">
                    <div className="px-3 py-2 border-b border-(--portal-standard-border) flex items-center justify-between gap-3">
                      <div className="text-xs text-(--portal-standard-muted)">Select one or more products</div>
                      <button type="button" onClick={() => setSelectedProducts([])} className="text-xs text-(--portal-standard-info-text) hover:underline">
                        Clear
                      </button>
                    </div>
                    <div className="max-h-64 overflow-auto px-3 py-2">
                      {productNames.map((name) => (
                        <label key={name} className="flex items-center gap-2 py-1.5 text-sm text-(--portal-standard-text)">
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-(--portal-standard-border) bg-(--portal-standard-border)/40"
                            checked={selectedProducts.includes(name)}
                            onChange={() => toggleProduct(name)}
                          />
                          <span className="truncate" title={name}>
                            {name}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                </details>
              </div>
            </div>

            {/* Tab bar */}
            <div className="flex items-center justify-between gap-4 mb-5">
              <div className="flex gap-1 rounded-xl bg-(--portal-standard-border)/40 p-1 ring-1 ring-(--portal-standard-border) w-fit">
                {TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleTabClick(tab.id)}
                    className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) ${
                      activeViews.has(tab.id) ? 'bg-(--portal-standard-surface) text-(--portal-standard-text) shadow-sm ring-1 ring-(--portal-standard-border)' : 'text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
                    }`}
                  >
                    {tab.label}
                    {tab.count > 0 && (
                      <span
                        className={`ml-2 text-[10px] rounded-full px-1.5 py-0.5 ${
                          activeViews.has(tab.id) ? 'bg-(--portal-standard-info-fg)/20 text-(--portal-standard-info-text)' : 'bg-(--portal-standard-border)/50 text-(--portal-standard-muted)'
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              {activeCount > 0 && (
                <button
                  type="button"
                  onClick={exportToXlsx}
                  className="inline-flex items-center gap-2 rounded-lg bg-(--portal-standard-info-text)/20 hover:bg-(--portal-standard-info-text)/30 border border-(--portal-standard-info-text)/30 hover:border-(--portal-standard-info-text)/50 px-3 py-1.5 text-sm text-(--portal-standard-info-text) hover:underline transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
                >
                  <ArrowDownTrayIcon className="h-4 w-4" />
                  Export XLSX
                </button>
              )}
            </div>

            {/* This week / combined description banner */}
            {activeViews.has('thisweek') && !isCombinedWeekSummary && (
              <div className="mb-4 text-xs text-(--portal-standard-info-text) rounded-xl bg-(--portal-standard-info-text)/5 ring-1 ring-(--portal-standard-info-fg)/20 px-4 py-2.5">
                Releases where preview, GA, or early access date falls within 7 days of today&nbsp;({weekAgoLabel} – {weekAheadLabel})
              </div>
            )}
            {isCombinedWeekSummary && (
              <div className="mb-4 text-xs text-(--portal-standard-info-text) rounded-xl bg-(--portal-standard-info-text)/5 ring-1 ring-(--portal-standard-info-fg)/20 px-4 py-2.5">
                Summary of releases with GA date in the past 7 days or the next 30 days&nbsp;({weekAgoLabel} – {format(addDays(startOfToday(), 30), 'MMM d, yyyy')})
              </div>
            )}

            {loading && <div className="text-sm text-(--portal-standard-muted)">Loading release plans…</div>}
            {!loading && error && <div className="text-sm text-(--portal-standard-danger-fg)">{error}</div>}

            {!loading && !error && activeCount === 0 && (
              <div className="text-sm text-(--portal-standard-muted)">
                {isCombinedWeekSummary
                  ? `No releases found with GA date between ${weekAgoLabel} and ${format(addDays(startOfToday(), 30), 'MMM d, yyyy')} matching the current filters.`
                  : activeViews.has('thisweek')
                    ? `No releases found within ±7 days of today (${weekAgoLabel} – ${weekAheadLabel}) matching the current filters.`
                    : 'No release plan items available.'}
              </div>
            )}

            {!loading && !error && activeCount > 0 && (
              <div className="space-y-5">
                {showSummaryLayout ? renderSummaryView() : renderProductGroups(activeGroups)}
              </div>
            )}
          </div>
        </div>
      </section>

      {renderModal()}
    </>
  )
}
