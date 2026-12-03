'use client'

import { useSession } from 'next-auth/react'
import AREAS from '@/app/graph-explorer/nav-areas'
import { filterAreasByNavScopes } from '@/lib/navPermissions'
import { mapAreasToNavGroups } from '@/components/nav/navModel'
import { useCommandPalette } from '@/components/command-palette/CommandPaletteProvider'
import { AccessStateNotice } from '@/components/ui/access-state'
import { BrowseByArea, MoreResources } from '@/components/home/BrowseByArea'
import { WhatToDo } from '@/components/home/HomeJobs'
import { accessStateForCause } from '@/lib/accessState'
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { AtAGlance, NeedsAttention } from './PosturePanel'
import { PostureProvider } from './PostureProvider'

export default function Overview() {
  const { data: session } = useSession()
  const { open: openSearch } = useCommandPalette()
  const areas = filterAreasByNavScopes(AREAS, session?.user?.navScopes ?? null)
  if (areas.length === 0) {
    // The portal decided at sign-in which Entra roles this account holds; this only explains that decision.
    const state = accessStateForCause({ cause: 'portal_permission', navigation: true }, { subject: 'Power Platform' })
    return <section className="space-y-4" aria-labelledby="pp-access-heading">
      <h1 id="pp-access-heading" className="text-2xl font-semibold">Power Platform access</h1>
      <AccessStateNotice state={state} />
    </section>
  }

  const groups = mapAreasToNavGroups(areas)

  return <PostureProvider>
    <section>
      <header className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight">Power Platform admin home</h1>
        <p className="portal-standard-muted mt-3 max-w-2xl">
          See what needs attention in your tenant, then jump to the tool you need.
        </p>
        <button type="button" onClick={openSearch} aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K"
          className="portal-btn portal-btn-secondary mt-5 inline-flex items-center gap-2">
          <MagnifyingGlassIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          Search pages, environments, or commands
          <kbd className="portal-standard-muted hidden text-xs sm:inline" aria-hidden="true">Ctrl/Cmd + K</kbd>
        </button>
      </header>
      <NeedsAttention />
      <WhatToDo />
      <AtAGlance />
      <BrowseByArea groups={groups} />
      <MoreResources />
    </section>
  </PostureProvider>
}
