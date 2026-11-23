'use client'
import { ChevronRightIcon, HomeIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { buildBreadcrumbTrail, getRoute } from '@/lib/route-registry'
import { useBreadcrumbOverride } from './BreadcrumbContext'
import { getNavigationWorkspace, workspaceViewHref } from '@/lib/navigation-workspaces'

const Breadcrumb = () => {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { labelOverride } = useBreadcrumbOverride()
  const workspace = getNavigationWorkspace(pathname)
  
  // Don't show breadcrumb on home page
  if (pathname === '/') return null
  
  // Build breadcrumb trail from route registry
  let breadcrumbItems = buildBreadcrumbTrail(pathname)

  // Context override takes priority, then query param fallback
  const overrideLabel = labelOverride ?? searchParams?.get('agentName') ?? searchParams?.get('breadcrumbLabel')
  if (overrideLabel) {
    breadcrumbItems = breadcrumbItems.map((item) =>
      item.isLast ? { ...item, title: overrideLabel } : item
    )
  }
  
  return (
    <nav aria-label="Breadcrumb" className="flex items-start justify-between gap-2 text-sm py-1 px-0 bg-transparent border-0">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 min-w-0 flex-1">
        <li className="flex shrink-0 items-center">
        <Link 
          href="/" 
          className="portal-nav-link flex min-h-8 items-center"
        >
          <HomeIcon className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">Home</span>
        </Link>
        </li>
        
        {/* Show all breadcrumb segments */}
        {breadcrumbItems.map((item, index) => {
          const target = getRoute(item.path)?.redirectTo || item.path
          const href = workspace?.members.includes(target)
            ? workspaceViewHref(workspace, target, searchParams?.toString() ?? '')
            : target
          // An unresolved `[param]` template would make the App Router throw and blank
          // the whole page, so degrade to plain text instead of rendering a bad link.
          const isLinkable = !item.isLast && !href.includes('[')
          return (
            <li key={`breadcrumb-${index}-${item.title}`} className="flex items-center gap-x-2 min-w-0 max-w-full">
              <ChevronRightIcon className="portal-nav-muted h-4 w-4 shrink-0" aria-hidden="true" />
              {isLinkable ? (
                <Link
                  href={href}
                  className="portal-nav-link min-w-0 min-h-8 text-sm leading-5 [overflow-wrap:anywhere]"
                >
                  {item.title}
                </Link>
              ) : (
                <span aria-current={item.isLast ? 'page' : undefined} className="portal-nav-muted block min-w-0 py-1.5 text-sm leading-5 [overflow-wrap:anywhere]">
                  {item.title}
                </span>
              )}
            </li>
          )
        })}
      </ol>
      
      <div className="flex items-center flex-shrink-0">
        <Link 
          href="/power-platform" 
          className="portal-nav-icon"
          title="Power Platform & Copilot Studio overview"
          aria-label="Portal overview"
        >
          <InformationCircleIcon className="h-4 w-4 md:h-5 md:w-5" aria-hidden="true" />
        </Link>
      </div>
    </nav>
  )
}

export default Breadcrumb
