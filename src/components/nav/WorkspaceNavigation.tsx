'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { getNavigationWorkspace, getWorkspaceView, workspaceViewHref } from '@/lib/navigation-workspaces'

export default function WorkspaceNavigation() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const workspace = getNavigationWorkspace(pathname)
  if (!workspace || workspace.navigation !== 'shell') return null

  const view = getWorkspaceView(workspace, pathname)
  const options = view?.options
  const hrefFor = (href: string) => workspaceViewHref(workspace, href, searchParams.toString())
  const currentHref = `${pathname}${searchParams.size ? `?${searchParams}` : ''}`
  const pillClass = (current: boolean) => `portal-pill inline-flex min-h-11 items-center rounded-lg border-2 px-3 py-2 text-sm [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 ${
    current ? 'border-current bg-current/15 font-semibold' : 'border-current/50 hover:border-current hover:bg-current/10'
  }`

  return (
    <section aria-label={`${workspace.label} workspace`} className="portal-header mb-3 rounded-xl border p-3 sm:p-4">
      <p className="mb-2 text-sm font-semibold">{workspace.label}</p>
      {workspace.scopeNote && <p className="mb-3 text-sm">{workspace.scopeNote}</p>}
      <nav aria-label={`${workspace.label} views`} className="flex min-w-0 flex-wrap gap-2">
        {workspace.views.map(item => (
          <Link
            key={item.href}
            href={view === item ? currentHref : hrefFor(item.href)}
            prefetch={false}
            aria-current={view === item ? 'page' : undefined}
            className={pillClass(view === item)}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {view && options && (
        // Sources are sibling pages of the current view; link directly rather than
        // requiring a select-then-submit step.
        <nav aria-label={`${view.label} sources`} className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          <span className="portal-standard-muted text-sm">{view.label} source:</span>
          {options.map(option => {
            const current = option.href === pathname
            return (
              <Link
                key={option.href}
                href={current ? currentHref : hrefFor(option.href)}
                prefetch={false}
                aria-current={current ? 'page' : undefined}
                className={pillClass(current)}
              >
                {option.label}
              </Link>
            )
          })}
        </nav>
      )}
    </section>
  )
}