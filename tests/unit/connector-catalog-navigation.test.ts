import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import AREAS from '@/app/graph-explorer/nav-areas'
import {
  collectNavSearchResults, findActiveItem, mapAreasToNavGroups, searchNavResults,
} from '@/components/nav/navModel'
import Overview from '@/app/power-platform/Overview'
import { NAVIGATION_WORKSPACES } from '@/lib/navigation-workspaces'
import { ROUTES } from '@/lib/route-registry'

vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: {} }, status: 'authenticated' }),
}))

const CATALOG = '/power-platform/connectors'
const groups = mapAreasToNavGroups(AREAS)
const items = groups.flatMap(group => group.items)
const search = collectNavSearchResults(groups)
const workspace = NAVIGATION_WORKSPACES.find(entry => entry.id === 'power-connector-governance')!

describe('connector catalog menu placement', () => {
  it('puts the catalog by name in the Governance & audit menu, one click from the group', () => {
    const governance = groups.find(group => group.id === 'governance')!
    const entry = governance.items.find(item => item.id === 'workspace-power-connector-governance')!

    expect(entry.label).toBe('Connector catalog & policies')
    expect(entry.href).toBe(CATALOG)
    expect(governance.items.length).toBeLessThanOrEqual(5)
  })

  it('lands on the catalog, keeps the other connector pages in the same workspace, and the workspace header matches the menu', () => {
    expect(workspace.label).toBe('Connector catalog & policies')
    expect(workspace.href).toBe(CATALOG)
    expect(workspace.views[0]).toEqual({ label: 'Connector catalog', href: CATALOG })
    expect(workspace.views.length).toBeLessThanOrEqual(5)
    for (const href of [
      '/power-platform/governance/advanced-connector-policies',
      '/power-platform/flow-operations',
      '/power-platform/governance/human-review',
    ]) {
      expect(workspace.members, href).toContain(href)
      expect(findActiveItem(items, href)?.item.id, href).toBe('workspace-power-connector-governance')
    }
  })

  it('keeps the ids that saved favorites and hidden pages depend on', () => {
    expect(items.map(item => item.id)).toContain('workspace-power-connector-governance')
    expect(search.find(result => result.id === 'power-connector-catalog')?.href).toBe(CATALOG)
    expect(search.find(result => result.href === '/power-platform/governance/human-review')?.id)
      .toBe('power-human-review-queue')
  })

  it('finds the catalog from menu search and stays reachable as a navigable route', () => {
    expect(searchNavResults(search, 'connector catalog')[0]).toMatchObject({
      href: CATALOG, path: expect.stringContaining('Governance & audit'),
    })
    expect(ROUTES[CATALOG]).toMatchObject({ title: 'Connector Catalog', navigable: true })
    expect(findActiveItem(items, CATALOG)?.item.href).toBe(CATALOG)
  })

  it('shows the catalog link on the home page with a description that says what is in it', () => {
    const markup = renderToStaticMarkup(createElement(Overview))
    expect(markup).toContain(`href="${CATALOG}"`)
    expect(markup).toContain('Connector catalog &amp; policies')
    expect(markup).toContain('Browse every connector with its icon and description')
  })
})
