'use client'

import Link from 'next/link'
import { useSession } from 'next-auth/react'
import AREAS from '@/app/graph-explorer/nav-areas'
import { filterAreasByNavScopes } from '@/lib/navPermissions'
import { mapAreasToNavGroups, type NavItemModel } from '@/components/nav/navModel'
import { navGroupIcon } from '@/components/nav/navGroupIcons'
import { AccessStateNotice } from '@/components/ui/access-state'
import { accessStateForCause } from '@/lib/accessState'
import { ChevronDownIcon } from '@heroicons/react/24/outline'
import PosturePanel from './PosturePanel'

function PageLinks({ items }: { items: NavItemModel[] }) {
  return <ul className="flex flex-col gap-1">
    {items.map(item => item.href && <li key={item.id}>
      <Link href={item.href} prefetch={false}
        className="portal-nav-link flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm"
        title={item.description}>
        <span>{item.label}</span>
        <span aria-hidden="true" className="portal-standard-muted">&rarr;</span>
      </Link>
    </li>)}
  </ul>
}

export default function Overview() {
  const { data: session } = useSession()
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
      <p className="portal-standard-muted mb-2 text-sm">Power Platform &amp; Copilot Studio</p>
      <h1 className="text-3xl font-semibold tracking-tight">What do you need to manage?</h1>
      <p className="portal-standard-muted mt-3 max-w-2xl">
        Start with a task. Related reports and advanced tools are inside each workspace.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <Link href="/power-platform/copilot-studio" prefetch={false} className="portal-btn portal-btn-primary">View agents</Link>
        <Link href="/power-platform/environments" prefetch={false} className="portal-btn portal-btn-secondary">Manage environments</Link>
        <Link href="/power-platform/governance/human-review" prefetch={false} className="portal-btn portal-btn-secondary">Review approvals</Link>
      </div>
    </header>
    <PosturePanel />
    <div className="grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
      {groups.map(group => {
        const Icon = navGroupIcon(group.id)
        const more = group.items.slice(3)
        return <section key={group.id} aria-labelledby={`task-${group.id}`} className="min-w-0 border-t pt-5">
          <h2 id={`task-${group.id}`} className="flex items-center gap-2 text-lg font-semibold">
            <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
            {group.label}
          </h2>
          <p className="portal-standard-muted mb-3 mt-2 max-w-prose text-sm">{group.description}</p>
          <PageLinks items={group.items.slice(0, 3)} />
          {more.length > 0 && <details className="group mt-1">
            <summary aria-label={`More tools in ${group.label}`}
              className="portal-nav-link flex min-h-11 w-full cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
              <span>More tools ({more.length})</span>
              <ChevronDownIcon className="h-4 w-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
            </summary>
            <PageLinks items={more} />
          </details>}
        </section>
      })}
    </div>
  </section>
}
