'use client'

import Link from 'next/link'
import { useSession } from 'next-auth/react'
import AREAS from '@/app/graph-explorer/nav-areas'
import { filterAreasByNavScopes } from '@/lib/navPermissions'
import { mapAreasToNavGroups, type NavItemModel } from '@/components/nav/navModel'
import { navGroupIcon } from '@/components/nav/navGroupIcons'
import { useCommandPalette } from '@/components/command-palette/CommandPaletteProvider'
import { AccessStateNotice } from '@/components/ui/access-state'
import { accessStateForCause } from '@/lib/accessState'
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import PosturePanel from './PosturePanel'

function PageLinks({ items }: { items: NavItemModel[] }) {
  return <ul className="flex flex-col gap-1">
    {items.map(item => {
      if (!item.href) return null
      const labelId = `home-${item.id}-label`
      const descriptionId = `home-${item.id}-description`
      // The name is the visible label; the description is announced as a description, not read as part of the name.
      return <li key={item.id}>
        <Link href={item.href} prefetch={false}
          aria-labelledby={labelId} aria-describedby={item.description ? descriptionId : undefined}
          className="portal-nav-link flex min-h-11 items-start justify-between gap-3 rounded-lg px-3 py-2 text-sm">
          <span className="min-w-0">
            <span id={labelId} className="block">{item.label}</span>
            {item.description && <span id={descriptionId} className="portal-standard-muted mt-0.5 block text-xs">{item.description}</span>}
          </span>
          <span aria-hidden="true" className="portal-standard-muted">&rarr;</span>
        </Link>
      </li>
    })}
  </ul>
}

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

  return <section>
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
    <PosturePanel />
    <section aria-labelledby="browse-heading">
      <h2 id="browse-heading" className="text-lg font-semibold">Browse by area</h2>
      <p className="portal-standard-muted mb-5 mt-1 text-sm">Every tool, grouped by area. Each link says what is inside it.</p>
      <div className="grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
        {groups.map(group => {
          const Icon = navGroupIcon(group.id)
          return <section key={group.id} aria-labelledby={`task-${group.id}`} className="min-w-0 border-t pt-5">
            <h3 id={`task-${group.id}`} className="flex items-center gap-2 text-lg font-semibold">
              <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
              {group.label}
            </h3>
            <p className="portal-standard-muted mb-3 mt-2 max-w-prose text-sm">{group.description}</p>
            <PageLinks items={group.items} />
          </section>
        })}
      </div>
    </section>
  </section>
}
