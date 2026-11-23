'use client'
import { useSession } from 'next-auth/react'
import { usePathname } from 'next/navigation'
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { installCsrfFetchInterceptor } from '@/lib/csrf-client'
import { OPEN_TENANT_SWITCHER } from '@/lib/tenant-switch'
import AppHeader from './AppHeader'
import Breadcrumb from './Breadcrumb'
import LeftNav from '@/components/nav/LeftNav'
import WorkspaceNavigation from '@/components/nav/WorkspaceNavigation'
import { BreadcrumbOverrideProvider } from './BreadcrumbContext'
import DocumentTitle from './DocumentTitle'
import { CommandPaletteProvider } from '@/components/command-palette/CommandPaletteProvider'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { UserPresenceProvider } from '@/components/UserPresence'

installCsrfFetchInterceptor()

interface ClientLayoutProps {
  children: React.ReactNode
}

export default function ClientLayout({ children }: ClientLayoutProps) {
  const pathname = usePathname()
  const isHome = pathname === '/'
  const isDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE === 'true'
  const { status, data: session } = useSession()
  const isAuthenticated = status === 'authenticated' && !session?.error
  const [mounted, setMounted] = useState(false)
  const [isNavOpen, setIsNavOpen] = useState(false)
  const [drawerTenantRequest, setDrawerTenantRequest] = useState(0)
  const navTriggerRef = useRef<HTMLElement | null>(null)

  const closeNavigation = useCallback(() => {
    setIsNavOpen(false)
    setDrawerTenantRequest(0)
  }, [])

  const openNavigation = useCallback(() => {
    navTriggerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    setIsNavOpen(true)
  }, [])

  // Below lg the tenant switcher lives in the drawer, so the header chip opens it there.
  useEffect(() => {
    const onRequest = () => {
      if (window.matchMedia('(min-width: 1024px)').matches) return
      setDrawerTenantRequest(1)
      openNavigation()
    }
    window.addEventListener(OPEN_TENANT_SWITCHER, onRequest)
    return () => window.removeEventListener(OPEN_TENANT_SWITCHER, onRequest)
  }, [openNavigation])

  useEffect(() => {
    setMounted(true)
  }, [])

  // One-time cleanup of the retired "Continue where you left off" store.
  // localStorage has no TTL, so the key would otherwise persist forever on
  // every browser that used the feature. Safe to delete after a release or two.
  useEffect(() => {
    try {
      window.localStorage.removeItem('portal360.recentPages')
    } catch {
      // Storage disabled or blocked — nothing to clean up
    }
  }, [])

  useEffect(() => {
    if (!isNavOpen) return
    const desktop = window.matchMedia('(min-width: 1024px)')
    const closeOnDesktop = () => { if (desktop.matches) closeNavigation() }
    desktop.addEventListener('change', closeOnDesktop)
    return () => desktop.removeEventListener('change', closeOnDesktop)
  }, [closeNavigation, isNavOpen])

  return (
    <BreadcrumbOverrideProvider>
    <CommandPaletteProvider>
    <UserPresenceProvider>
    <DocumentTitle />
    {/* Root flex container: add background + text colors so the right pane honors dark mode */}
    <div className="flex h-dvh min-w-0 overflow-hidden force-app-surface bg-gray-50 dark:bg-neutral-900 text-gray-900 dark:text-gray-100">
    {/* Persistent sidebar — shown for every authenticated route, including home.
        Home used to render its own copy inside DashboardContent, which produced a
        duplicate shell (nested <main>, doubled padding, no focus trap). */}
    {isAuthenticated && (
      <div className="hidden h-full min-h-0 shrink-0 lg:flex" inert={isNavOpen}>
        <LeftNav />
      </div>
    )}
    {/* Mobile nav drawer */}
    {isAuthenticated && (
      <Dialog open={isNavOpen} onOpenChange={open => { if (open) setIsNavOpen(true); else closeNavigation() }}>
        <DialogContent
          placement="left"
          unstyled
          showClose={false}
          aria-describedby={undefined}
          className="portal-nav-shell flex flex-col"
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (navTriggerRef.current?.getClientRects().length) navTriggerRef.current.focus()
            else document.getElementById('main-content')?.focus()
          }}
          onEscapeKeyDown={event => {
            // Radix observes Escape in capture; let the focused navigation
            // control consume it before dismissing the whole drawer.
            if (event.target instanceof Element && event.target.closest('[data-nav-escape-boundary="true"]')) event.preventDefault()
          }}
          onKeyDown={event => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') closeNavigation()
          }}
          onClickCapture={(event) => {
            if (event.target instanceof Element && event.target.closest('a[href]')) {
              closeNavigation()
            }
          }}
        >
          <DialogTitle className="sr-only">Navigation menu</DialogTitle>
          <LeftNav inDrawer onCloseNavigation={closeNavigation} initialTenantRequest={drawerTenantRequest} />
        </DialogContent>
      </Dialog>
    )}
  {/* Main content */}
  {/* Main scrollable content area; enforce dark background to avoid white pane in headless */}
      <main id="main-content" tabIndex={-1} inert={isNavOpen} className={`flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden app-gradient ${!isHome ? 'portal-surface' : ''} ${mounted && isHome ? 'home-depth' : ''}`}>
        {isDemoMode && (
          <div role="status" className="shrink-0 px-4 sm:px-8 py-2 border-b border-amber-400/30 bg-amber-500/10 text-[color:var(--portal-standard-text)] text-xs sm:text-sm">
            Demo mode: sample/sandbox data only. Actions may be limited or simulated.
          </div>
        )}
        <Suspense fallback={null}>
        {isHome && !isAuthenticated ? (
          // Home + not authed: show only children (login UI takes full control)
          <div className="flex-1 min-h-0 overflow-y-auto">
            {children}
          </div>
        ) : (
          <div className="portal-task-layout w-full mx-auto flex-1 flex flex-col min-h-0">
            <AppHeader onOpenNav={openNavigation} />
            {isHome ? (
              // Home: flatten one level — render without the outer rounded card
              <div className="portal-task-content flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6 md:py-10">
                {children}
              </div>
            ) : (
              // Default: content card wrapper with breadcrumb
              <div className="portal-task-frame flex-1 min-h-0 overflow-hidden px-2 sm:px-4 lg:px-8 pt-2 pb-3 sm:pb-6 md:pb-10">
                <div className="portal-task-card rounded-2xl border portal-card ring-1 ring-black/5 dark:ring-white/5 flex flex-col min-h-0 h-full overflow-hidden">
                  <div className="portal-breadcrumb-bar shrink-0 px-3 sm:px-6 md:px-8">
                    <Breadcrumb />
                  </div>
                  {/* Short-height layouts scroll the chrome too; see globals.css. */}
                  <div className="portal-task-content flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 md:px-8 pt-2 pb-3 sm:pb-6 md:pb-8">
                    <WorkspaceNavigation key={pathname} />
                    {children}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        </Suspense>
      </main>
    </div>
    </UserPresenceProvider>
    </CommandPaletteProvider>
    </BreadcrumbOverrideProvider>
  )
}
