export default function PowerPlatformLoading() {
  return (
    <div
      className="p-4 sm:p-6 min-w-0"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading Power Platform…</span>
      {/* Page header */}
      <div className="animate-pulse mb-8 flex items-center gap-3">
        <div className="w-9 h-9 bg-(--portal-standard-border)/50 rounded-lg flex-shrink-0" />
        <div>
          <div className="h-8 bg-(--portal-standard-border)/50 rounded w-48 mb-2" />
          <div className="h-4 bg-(--portal-standard-border)/50 rounded w-72" />
        </div>
      </div>

      {/* Group cards — two groups of tiles */}
      <div className="space-y-6">
        {[8, 6].map((itemCount, gi) => (
          <div
            key={gi}
            className="animate-pulse bg-(--portal-standard-panel) rounded-xl border border-(--portal-standard-border) p-5"
          >
            {/* Group header */}
            <div className="flex items-center gap-3 mb-4 pb-4 border-b border-(--portal-standard-border)">
              <div className="w-7 h-7 bg-(--portal-standard-border)/50 rounded-md" />
              <div>
                <div className="h-5 bg-(--portal-standard-border)/50 rounded w-44 mb-1" />
                <div className="h-3 bg-(--portal-standard-border)/50 rounded w-60" />
              </div>
            </div>

            {/* Tile grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {Array.from({ length: itemCount }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-3 flex items-start gap-2"
                >
                  <div className="w-6 h-6 bg-(--portal-standard-border)/50 rounded mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="h-3.5 bg-(--portal-standard-border)/50 rounded w-3/4 mb-1.5" />
                    <div className="h-3 bg-(--portal-standard-border)/50 rounded w-full" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
