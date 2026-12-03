/**
 * Fallback while any Power Platform page without its own loading state streams in.
 * The home page has its own placeholder (`HomeSkeleton`); this one matches the
 * standard page layout: a header with an icon tile, title and one-line description,
 * a row of controls, and one panel of rows.
 */
export default function PowerPlatformLoading() {
  return (
    <div className="min-w-0 p-4 sm:p-6" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading Power Platform…</span>
      <div className="animate-pulse" aria-hidden="true">
        <div className="mb-4 flex items-center gap-3">
          <div className="h-10 w-10 shrink-0 rounded-xl bg-(--portal-standard-border)/50" />
          <div className="min-w-0 flex-1">
            <div className="h-6 w-56 max-w-full rounded bg-(--portal-standard-border)/50" />
            <div className="mt-2 h-4 w-96 max-w-full rounded bg-(--portal-standard-border)/50" />
          </div>
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="h-9 w-64 max-w-full rounded-lg bg-(--portal-standard-border)/50" />
          <div className="h-9 w-28 rounded-lg bg-(--portal-standard-border)/50" />
          <div className="h-9 w-28 rounded-lg bg-(--portal-standard-border)/50" />
        </div>

        <div className="portal-card rounded-xl border p-4">
          <div className="mb-4 h-5 w-40 rounded bg-(--portal-standard-border)/50" />
          <div className="space-y-3">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="h-4 w-full rounded bg-(--portal-standard-border)/50" />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
