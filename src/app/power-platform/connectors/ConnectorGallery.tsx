'use client'

import type { CatalogConnector } from '@/lib/power-platform/connectorCatalog'

import { ConnectorCard } from './ConnectorCard'

export const GALLERY_PAGE_SIZE = 48

export function ConnectorGallery({ connectors }: { connectors: readonly CatalogConnector[] }) {
  return (
    <ul role="list" aria-label="Connectors" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {connectors.map(connector => (
        <li key={connector.id} className="min-w-0">
          <ConnectorCard connector={connector} />
        </li>
      ))}
    </ul>
  )
}

/** Placeholder cards while the catalog is read page by page. */
export function GallerySkeleton({ count = 8 }: { count?: number }) {
  return (
    <div aria-hidden="true" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="portal-card h-44 animate-pulse rounded-xl border p-4">
          <div className="flex items-start gap-3">
            <div className="h-12 w-12 rounded-lg bg-(--portal-standard-border)" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-2/3 rounded bg-(--portal-standard-border)" />
              <div className="h-3 w-1/3 rounded bg-(--portal-standard-border)" />
            </div>
          </div>
          <div className="mt-4 space-y-2">
            <div className="h-3 w-full rounded bg-(--portal-standard-border)" />
            <div className="h-3 w-5/6 rounded bg-(--portal-standard-border)" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function GalleryPagination({
  page, pageCount, onPageChange,
}: { page: number; pageCount: number; onPageChange: (page: number) => void }) {
  if (pageCount <= 1) return null
  return (
    <nav aria-label="Connector catalog pages" className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={page <= 1} onClick={() => onPageChange(1)}>
          First<span className="sr-only"> page</span>
        </button>
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          Previous<span className="sr-only"> page</span>
        </button>
      </div>
      <p className="text-sm text-(--portal-standard-muted)" aria-current="page">
        Page {page.toLocaleString()} of {pageCount.toLocaleString()}
      </p>
      <div className="flex items-center gap-2">
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
          Next<span className="sr-only"> page</span>
        </button>
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={page >= pageCount} onClick={() => onPageChange(pageCount)}>
          Last<span className="sr-only"> page</span>
        </button>
      </div>
    </nav>
  )
}
