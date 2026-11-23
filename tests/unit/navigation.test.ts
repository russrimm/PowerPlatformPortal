import { describe, expect, it, vi } from 'vitest'
import AREAS, { NAV_CATALOG_AREAS, type NavChild } from '@/app/graph-explorer/nav-areas'
import {
  collectNavSearchResults, findActiveItem, isNavItemHidden, mapAreasToNavGroups,
  normalizeNavGroupIds, searchNavResults,
} from '@/components/nav/navModel'
import { filterAreasByNavScopes } from '@/lib/navPermissions'
import { NAVIGATION_WORKSPACES, workspaceViewHref } from '@/lib/navigation-workspaces'
import { ROUTES } from '@/lib/route-registry'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Overview from '@/app/power-platform/Overview'

vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: {} }, status: 'authenticated' }),
}))

const groups = mapAreasToNavGroups(AREAS)
const items = groups.flatMap(group => group.items)
const search = collectNavSearchResults(groups)

describe('task-first navigation', () => {
  it('uses short, ordered task groups with no more than five destinations each', () => {
    expect(groups.map(group => group.label)).toEqual([
      'Agents', 'Environments', 'Apps & flows', 'Data & access', 'Governance', 'Costs & usage',
    ])
    for (const group of groups) {
      expect(group.items.length).toBeGreaterThan(0)
      expect(group.items.length).toBeLessThanOrEqual(5)
      expect(group.items.every(item => item.href && !item.children?.length)).toBe(true)
    }
    expect(groups[0].items[0].href).toBe('/power-platform/copilot-studio')
    expect(groups[1].items[0].href).toBe('/power-platform/environments')
  })

  it('keeps every original catalog page searchable and attached to its task', () => {
    const inspect = (entries: NavChild[]) => {
      for (const entry of entries) {
        if (entry.href) {
          expect(search.some(result => result.href === entry.href), entry.href).toBe(true)
          expect(findActiveItem(items, entry.href), entry.href).toBeDefined()
        }
        inspect(entry.children ?? [])
      }
    }
    NAV_CATALOG_AREAS.forEach(area => inspect(area.subpages ?? []))
    expect(searchNavResults(search, 'User Prompt Report')[0]).toMatchObject({
      href: '/power-platform/copilot-studio/user-prompt-report',
      path: expect.stringContaining('Agents'),
    })

  })

  it('keeps every navigable static page accessible instead of dropping the old More tools links', () => {
    for (const [href, config] of Object.entries(ROUTES)) {
      if (!config.navigable || !href.startsWith('/power-platform/') || href.includes('[')) continue
      expect(search.some(result => result.href === href), href).toBe(true)
      expect(findActiveItem(items, href), href).toBeDefined()
    }
  })

  it('renders the same ordered home sections with secondary tools behind native disclosures', () => {
    const markup = renderToStaticMarkup(createElement(Overview))
    let previous = -1
    for (const group of groups) {
      const position = markup.indexOf(`id="task-${group.id}"`)
      expect(position).toBeGreaterThan(previous)
      previous = position
    }
    expect(markup).toContain('<details class="group mt-1">')
    expect(markup).not.toContain('<details open')
    expect(markup).toMatch(/<details[^>]*>[\s\S]*href="\/power-platform\/release-planner"/)
    expect(markup).not.toContain('More Power Platform tools')
  })

  it('selects only the correct workspace, including on nested detail pages', () => {
    const active = findActiveItem(items, '/power-platform/copilot-studio/user-prompt-report')
    expect(active?.item.id).toBe('workspace-copilot-studio-analytics')
    expect(findActiveItem(items, '/power-platform/copilot-studio/agent-builder')?.item.id)
      .toBe('workspace-copilot-studio-build')
    expect(findActiveItem(items, '/power-platform/copilot-studio/agent-123')?.item.id)
      .toBe('workspace-copilot-studio-analytics')
    expect(findActiveItem(items, '/power-platform/environments/request')?.item.label)
      .toBe('Request an environment')
  })

  it('preserves old favorites and hidden categories without hiding unrelated tasks', () => {
    expect(search.find(result => result.id === 'power-user-prompt-report')?.href)
      .toBe('/power-platform/copilot-studio/user-prompt-report')
    const analytics = items.find(item => item.id === 'workspace-copilot-studio-analytics')!
    expect(isNavItemHidden(analytics, new Set(['power-user-prompt-report']))).toBe(false)
    expect(isNavItemHidden(analytics, new Set(['power-copilot-studio-&-agents']))).toBe(true)
    expect(isNavItemHidden(analytics, new Set(['power-platform']))).toBe(true)
    const environments = items.find(item => item.href === '/power-platform/environments')!
    expect(isNavItemHidden(environments, new Set(['power-copilot-studio-&-agents']))).toBe(false)
    expect(normalizeNavGroupIds(['platforms'])).toEqual(groups.map(group => group.id))
  })

  it('retains the navigation grant and keeps workspace tabs compact', () => {
    expect(mapAreasToNavGroups(filterAreasByNavScopes(AREAS, []))).toEqual([])
    for (const workspace of NAVIGATION_WORKSPACES.filter(entry => entry.navigation === 'shell')) {
      expect(workspace.views.length).toBeLessThanOrEqual(5)
      for (const href of workspace.members) expect(findActiveItem(items, href), href).toBeDefined()
    }
    const workspace = NAVIGATION_WORKSPACES.find(entry => entry.id === 'copilot-studio-analytics')!
    expect(workspaceViewHref(workspace, workspace.href, 'tenant=untrusted&search=test'))
      .toBe(workspace.href)
  })

  it('opens one menu at a time and still lets the current menu close', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    })
    try {
      const store = await import('@/components/nav/navPreferencesStore')
      const ids = groups.map(group => group.id)
      store.toggleGroupCollapsed('agents', ids)
      expect(store.getNavPreferences().collapsedGroups).toEqual(ids.filter(id => id !== 'agents'))
      store.toggleGroupCollapsed('environments', ids)
      expect(store.getNavPreferences().collapsedGroups).toEqual(ids.filter(id => id !== 'environments'))
      store.toggleGroupCollapsed('environments', ids)
      expect(new Set(store.getNavPreferences().collapsedGroups)).toEqual(new Set(ids))
      store.revealGroup('agents', ids)
      store.revealGroup('environments', ids)
      expect(store.getNavPreferences().collapsedGroups).toEqual(ids.filter(id => id !== 'environments'))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
