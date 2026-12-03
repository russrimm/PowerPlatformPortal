import { ArrowTopRightOnSquareIcon, ChevronDownIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'

import { navGroupIcon } from '@/components/nav/navGroupIcons'
import type { NavGroupModel, NavItemModel } from '@/components/nav/navModel'
import { HOME_RESOURCES } from '@/lib/home-jobs'

function PageLinks({ items, idPrefix }: { items: NavItemModel[]; idPrefix: string }) {
  return <ul className="flex flex-col gap-1">
    {items.map(item => {
      if (!item.href) return null
      const labelId = `${idPrefix}-${item.id}-label`
      const descriptionId = `${idPrefix}-${item.id}-description`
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

/**
 * Every area with all its tools and what each one does. Small screens get closed
 * accordions (native details, so they work without JavaScript); wider screens get
 * the open grid. The two are separate server-rendered blocks and CSS shows one.
 */
export function BrowseByArea({ groups }: { groups: NavGroupModel[] }) {
  return <section aria-labelledby="browse-heading">
    <h2 id="browse-heading" className="text-lg font-semibold">Browse by area</h2>
    <p className="portal-standard-muted mb-5 mt-1 text-sm">Every tool, grouped by area. Each link says what is inside it.</p>

    <div className="space-y-2 md:hidden" data-browse-layout="accordion">
      {groups.map(group => {
        const Icon = navGroupIcon(group.id)
        return <details key={group.id} className="group portal-card rounded-xl border">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-3 text-base font-semibold [&::-webkit-details-marker]:hidden">
            <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{group.label}</span>
            <span className="portal-standard-muted text-xs font-normal">{group.items.length}</span>
            <ChevronDownIcon className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="px-2 pb-3">
            <p className="portal-standard-muted mb-2 px-3 text-sm">{group.description}</p>
            <PageLinks items={group.items} idPrefix="home-m" />
          </div>
        </details>
      })}
    </div>

    <div className="hidden gap-x-10 gap-y-8 md:grid md:grid-cols-2 xl:grid-cols-3" data-browse-layout="grid">
      {groups.map(group => {
        const Icon = navGroupIcon(group.id)
        return <section key={group.id} aria-labelledby={`task-${group.id}`} className="min-w-0 border-t pt-5">
          <h3 id={`task-${group.id}`} className="flex items-center gap-2 text-lg font-semibold">
            <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
            {group.label}
          </h3>
          <p className="portal-standard-muted mb-3 mt-2 max-w-prose text-sm">{group.description}</p>
          <PageLinks items={group.items} idPrefix="home" />
        </section>
      })}
    </div>
  </section>
}

/** Outside sites that belong with this portal. They are not pages here, so each opens in a new tab. */
export function MoreResources() {
  return <section aria-labelledby="resources-heading" className="mt-10 border-t pt-5">
    <h2 id="resources-heading" className="text-lg font-semibold">More resources</h2>
    <ul className="mt-3 space-y-3">
      {HOME_RESOURCES.map(resource => <li key={resource.id} className="max-w-prose">
        <a href={resource.href} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-8 items-center gap-1.5 text-sm font-medium text-(--portal-standard-info-text) underline-offset-2 hover:underline">
          {resource.label}
          <ArrowTopRightOnSquareIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        <p className="portal-standard-muted text-xs">{resource.description}</p>
      </li>)}
    </ul>
  </section>
}
