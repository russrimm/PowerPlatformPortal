function Bar({ className }: { className: string }) {
  return <div className={`rounded bg-(--portal-standard-border)/50 ${className}`} />
}

/**
 * Placeholder with the same order and footprint as the loaded home page: title and
 * search, the attention strip, eight job cards, the figures row, and the six areas.
 * It is decoration only; the caller supplies the loading announcement.
 */
export function HomeSkeleton() {
  return (
    <div className="animate-pulse" aria-hidden="true">
      <div className="mb-8">
        <Bar className="h-9 w-80 max-w-full" />
        <Bar className="mt-3 h-4 w-full max-w-2xl" />
        <div className="portal-card mt-5 h-9 w-80 max-w-full rounded-lg border" />
      </div>

      <div className="mb-10">
        <Bar className="mb-3 h-6 w-40" />
        <div className="portal-card min-h-24 rounded-xl border" />
      </div>

      <div className="mb-10">
        <Bar className="mb-4 h-6 w-56" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className="portal-card min-h-28 rounded-xl border p-4">
              <Bar className="h-5 w-3/4" />
              <Bar className="mt-3 h-3 w-full" />
              <Bar className="mt-4 h-3 w-1/2" />
            </div>
          ))}
        </div>
      </div>

      <div className="mb-10">
        <Bar className="mb-3 h-6 w-32" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {Array.from({ length: 5 }, (_, index) => <div key={index} className="portal-tile min-h-16 rounded-xl" />)}
        </div>
      </div>

      <Bar className="mb-5 h-6 w-44" />
      <div className="grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="border-t pt-5">
            <Bar className="h-6 w-48" />
            <Bar className="mb-4 mt-3 h-3 w-64 max-w-full" />
            <Bar className="h-10 w-full" />
          </div>
        ))}
      </div>
    </div>
  )
}
