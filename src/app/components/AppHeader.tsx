'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import useSWR from 'swr'
import AccountMenu from './AccountMenu'
import GlobalAdminSearch from './GlobalAdminSearch'
import TenantChip from './TenantChip'
import ThemeSelector from './ThemeSelector'

interface AppHeaderProps {
  onOpenNav?: () => void
}

const HEADER_ASSET_SWR_OPTIONS = {
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  shouldRetryOnError: false,
  keepPreviousData: false,
  dedupingInterval: 60 * 60 * 1000,
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unexpected photo encoding')))
    reader.onerror = () => reject(reader.error ?? new Error('Photo could not be read'))
    reader.readAsDataURL(blob)
  })
}

async function fetchPhotoDataUrl(signal: AbortSignal): Promise<string> {
  const res = await fetch('/api/graph/me/photo', { signal, cache: 'no-store' })
  if (!res.ok) throw new Error('No profile photo')
  return blobToDataUrl(await res.blob())
}

async function fetchBrandingLogo(signal: AbortSignal): Promise<string> {
  const res = await fetch('/api/graph/organizational-branding/logo', { signal, cache: 'no-store' })
  if (!res.ok) throw new Error('No branding logo')
  const data: unknown = await res.json()
  const dataUrl = data && typeof data === 'object' && (data as { success?: unknown }).success === true
    ? (data as { dataUrl?: unknown }).dataUrl
    : undefined
  if (typeof dataUrl !== 'string' || !dataUrl) throw new Error('No branding logo')
  return dataUrl
}

export default function AppHeader({ onOpenNav }: AppHeaderProps) {
  const { data: session, status } = useSession()
  const identityKey = session?.user?.email ?? session?.user?.name ?? 'me'
  const provider = session?.authProvider
  const graphAssetsEnabled = status === 'authenticated' && !!session?.user && !session.error && provider === 'azure-ad'
  const scopeKey = JSON.stringify([provider, identityKey, graphAssetsEnabled])
  const [assetScope, setAssetScope] = useState(() => ({
    key: scopeKey, revision: 0, controller: new AbortController(),
  }))
  // A returning provider needs a new generation, not cached or in-flight assets
  // from before the intervening sign-in.
  if (assetScope.key !== scopeKey) {
    setAssetScope({ key: scopeKey, revision: assetScope.revision + 1, controller: new AbortController() })
  }
  useEffect(() => {
    const { controller } = assetScope
    // Strict Mode can cancel a scope while retaining it for a second setup.
    const renewCanceledScope = () => {
      setAssetScope(current => current === assetScope
        ? { ...current, revision: current.revision + 1, controller: new AbortController() }
        : current)
    }
    controller.signal.addEventListener('abort', renewCanceledScope, { once: true })
    return () => {
      controller.abort()
      controller.signal.removeEventListener('abort', renewCanceledScope)
    }
  }, [assetScope])

  // No photo or branding is a normal state (fall back to initials / brand text), so errors are
  // not retried; the long deduping interval keeps remounts from refetching.
  const { data: photoData } = useSWR<string>(
    graphAssetsEnabled ? ['header-photo', provider, identityKey, assetScope.revision] : null,
    () => fetchPhotoDataUrl(assetScope.controller.signal),
    HEADER_ASSET_SWR_OPTIONS,
  )
  const { data: brandingData } = useSWR<string>(
    graphAssetsEnabled ? ['header-branding-logo', provider, identityKey, assetScope.revision] : null,
    () => fetchBrandingLogo(assetScope.controller.signal),
    HEADER_ASSET_SWR_OPTIONS,
  )
  const photoUrl = graphAssetsEnabled ? photoData ?? null : null
  const organizationalLogo = graphAssetsEnabled ? brandingData ?? null : null

  const userName = session?.user?.name ?? session?.user?.email ?? 'User'

  // The header is positioned above page content (some of which uses z-50) so the account menu is never covered.
  return (
    <header className="relative z-[60] w-full border-b shadow-sm portal-header shrink-0">
      <div className="flex flex-wrap items-center min-h-16 px-4 sm:px-6 lg:px-8 gap-x-2 sm:gap-x-4 gap-y-2 py-2">
        {/* Left: hamburger + branding */}
        <div className="order-1 flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onOpenNav}
            className="lg:hidden inline-flex shrink-0 items-center justify-center rounded-md border border-gray-300 dark:border-slate-700 bg-gray-100 dark:bg-slate-900/70 p-2 text-gray-600 dark:text-slate-200 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-slate-800 transition-colors"
            aria-label="Open navigation"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
              <path fill="currentColor" d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h16v2H4v-2z" />
            </svg>
          </button>

          {organizationalLogo && (
            // next/image is not usable here: the logo arrives as a runtime data:
            // URL from Graph, which the image optimizer cannot fetch or cache.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={organizationalLogo} alt="Organization logo" width={64} height={32} className="h-8 w-16 shrink-0 object-contain" />
          )}
          <Link href="/" className="portal-nav-link shrink-0 px-1 text-base font-semibold tracking-tight">
            Power Platform &amp; Copilot Studio
          </Link>
        </div>

        {/* Account: first row beside the brand below xl, far right at xl. */}
        {session && (
          <div className="order-2 ml-auto flex shrink-0 items-center xl:order-4 xl:ml-0">
            <AccountMenu userName={userName} email={session.user?.email} photoUrl={photoUrl} />
          </div>
        )}

        {/* Center: global search / command palette trigger */}
        <div className="order-4 w-full min-w-0 xl:order-2 xl:w-auto xl:flex-1 xl:basis-64 xl:max-w-lg">
          <GlobalAdminSearch mode="inline" />
        </div>

        {/* Tenant context and theme: own row below xl so the active tenant never truncates. */}
        <div className={`order-3 flex w-full min-w-0 flex-wrap items-center gap-2 sm:gap-3 xl:order-3 xl:ml-auto xl:w-auto xl:justify-end ${session ? '' : 'ml-auto'}`}>
          {session && <TenantChip />}
          <ThemeSelector />
        </div>
      </div>
    </header>
  )
}