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
const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')

describe('task-first navigation', () => {
  it('uses short, ordered task groups with no more than five destinations each', () => {
    expect(groups.map(group => group.label)).toEqual([
      'Agents', 'Environments & releases', 'Apps & flows', 'Dataverse & security',
      'Governance & audit', 'Costs, capacity & usage',
    ])
    expect(groups.map(group => group.id)).toEqual([
      'agents', 'environments', 'apps-flows', 'data-access', 'governance', 'costs-usage',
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

  it('keeps every navigable static page accessible instead of dropping any link', () => {
    for (const [href, config] of Object.entries(ROUTES)) {
      if (!config.navigable || !href.startsWith('/power-platform/') || href.includes('[')) continue
      expect(search.some(result => result.href === href), href).toBe(true)
      expect(findActiveItem(items, href), href).toBeDefined()
    }
  })

  it('renders every task group in order with all its links and a visible description for each', () => {
    const markup = renderToStaticMarkup(createElement(Overview))
    // The open grid (wider screens) lists every group in order with every destination and its description.
    const grid = markup.slice(markup.indexOf('data-browse-layout="grid"'))
    let previous = -1
    for (const group of groups) {
      const position = grid.indexOf(`id="task-${group.id}"`)
      expect(position).toBeGreaterThan(previous)
      previous = position
      for (const item of group.items) {
        expect(grid, item.label).toContain(`href="${item.href}"`)
        expect(item.description, item.label).toBeTruthy()
        expect(grid, item.label).toContain(escapeHtml(item.description!))
      }
    }
    // Descriptions are text, not hover tooltips.
    expect(markup).not.toMatch(/<a [^>]*title=/)
    expect(markup).not.toContain('More tools')
    expect(markup).toContain('href="/power-platform/release-planner"')
    expect(markup).toContain('href="/power-platform/purview"')
    expect(markup).toContain('href="/power-platform/environment-telemetry"')
  })

  it('offers the same areas as closed native accordions for small screens, without needing script', () => {
    const markup = renderToStaticMarkup(createElement(Overview))
    const accordion = markup.slice(
      markup.indexOf('data-browse-layout="accordion"'), markup.indexOf('data-browse-layout="grid"'),
    )
    expect(accordion.match(/<details/g)).toHaveLength(groups.length)
    expect(accordion).not.toMatch(/<details[^>]* open/)
    for (const group of groups) {
      expect(accordion).toContain(escapeHtml(group.label))
      for (const item of group.items) expect(accordion, item.label).toContain(`href="${item.href}"`)
    }
    // Each block is shown by CSS alone, and ids stay unique across the two.
    expect(markup).toContain('space-y-2 md:hidden')
    expect(markup).toContain('hidden gap-x-10')
    const ids = [...markup.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('names each link by its label and describes it by its description', () => {
    const markup = renderToStaticMarkup(createElement(Overview))
    const link = items.find(item => item.href === '/power-platform/purview')!
    expect(markup).toContain(`aria-labelledby="home-${link.id}-label"`)
    expect(markup).toContain(`aria-describedby="home-${link.id}-description"`)
  })

  it('opens with a statement of purpose, then needs attention, jobs, figures, and the area map', () => {
    const markup = renderToStaticMarkup(createElement(Overview))
    const order = [
      'Power Platform admin home', 'id="posture-heading"', 'id="jobs-heading"', 'id="glance-heading"',
      'id="browse-heading"', 'id="resources-heading"',
    ].map(marker => markup.indexOf(marker))
    expect(order.every(position => position > -1)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(markup).toContain('See what needs attention in your tenant')
    expect(markup).toContain('Search pages, environments, or commands')
    expect(markup).toContain('What do you want to do?')
    expect(markup).not.toMatch(/What do you need to manage|View agents|Review approvals|inside each workspace/)
  })

  it('moves the audit pages into their own workspace and keeps every group at five or fewer', () => {
    const labels = (id: string) => groups.find(group => group.id === id)!.items.map(item => item.label)
    expect(labels('governance')).toEqual([
      'Data policies (DLP)', 'Connectors & human review', 'Tenant settings & roles', 'Audit & alerts', 'Microsoft Purview',
    ])
    expect(labels('costs-usage')).toEqual(['Billing & pay-as-you-go', 'Capacity & storage', 'Usage & adoption'])
    expect(labels('apps-flows')).toEqual(['Inventory reports', 'Power Apps', 'Cloud flows', 'Run logs & telemetry'])
    expect(labels('apps-flows')).toContain('Run logs & telemetry')
    expect(labels('apps-flows')).toHaveLength(4)

    const views = (id: string) => NAVIGATION_WORKSPACES.find(entry => entry.id === id)!.views.map(view => view.label)
    expect(views('power-audit-alerts')).toEqual(['Admin activity', 'Tenant drift', 'Alerts'])
    expect(views('power-tenant-administration')).toEqual(['Tenant settings', 'Role assignments', 'Cross-tenant reports'])
    expect(views('power-usage')).toEqual(['Usage', 'App launches', 'Recommendations', 'Known issues'])
    expect(views('power-run-logs')).toEqual(['Desktop flow runs', 'Dataverse logs', 'Environment telemetry'])

    const owner = (href: string) => findActiveItem(items, href)?.item.id
    expect(owner('/power-platform/governance/admin-activity')).toBe('workspace-power-audit-alerts')
    expect(owner('/power-platform/tenant-drift')).toBe('workspace-power-audit-alerts')
    expect(owner('/power-platform/governance/alerts')).toBe('workspace-power-audit-alerts')
    expect(owner('/power-platform/environment-telemetry')).toBe('workspace-power-run-logs')
    expect(owner('/power-platform/known-issues')).toBe('workspace-power-usage')
    expect(owner('/power-platform/role-assignments')).toBe('workspace-power-tenant-administration')
  })

  it('keeps old favorites and hidden pages working for pages that moved', () => {
    for (const [id, href] of [
      ['power-admin-activity', '/power-platform/governance/admin-activity'],
      ['power-alerts', '/power-platform/governance/alerts'],
      ['power-tenant-drift-report', '/power-platform/tenant-drift'],
      ['power-environment-telemetry', '/power-platform/environment-telemetry'],
    ]) expect(search.find(result => result.id === id)?.href, id).toBe(href)

    const audit = items.find(item => item.id === 'workspace-power-audit-alerts')!
    expect(isNavItemHidden(audit, new Set(['power-admin-activity']))).toBe(false)
    expect(isNavItemHidden(audit, new Set(['power-admin-activity', 'power-alerts', 'power-tenant-drift-report']))).toBe(true)
  })

  it('ignores saved favorites and hidden entries for the removed Managed app builder page', () => {
    const retired = 'power-managed-app-builder'
    expect(Object.hasOwn(ROUTES, '/power-platform/managed-apps')).toBe(false)
    expect(search.some(result => result.id === retired || result.href === '/power-platform/managed-apps')).toBe(false)
    expect(items.some(item => isNavItemHidden(item, new Set([retired])))).toBe(false)
  })

  it('keeps one name for the review queue and does not mention retired labels', () => {
    const queue = search.find(result => result.href === '/power-platform/governance/human-review')!
    expect(queue.label).toBe('Human Review Requests')
    expect(queue.id).toBe('power-human-review-queue')
    expect(ROUTES['/power-platform/governance/human-review'].title).toBe('Human Review Requests')
    const workspace = NAVIGATION_WORKSPACES.find(entry => entry.id === 'power-connector-governance')!
    expect(workspace.views.map(view => view.label)).toContain('Human review requests')
    expect(workspace.views.map(view => view.label)).not.toContain('Human review queue')
  })

  it('keeps saved-preference ids stable when labels change', () => {
    const ids = items.map(item => item.id)
    expect(ids).toEqual(expect.arrayContaining([
      'workspace-copilot-studio-analytics', 'workspace-copilot-studio-build', 'workspace-copilot-studio-governance',
      'workspace-dataverse-administration', 'workspace-dataverse-access', 'workspace-power-data-policies',
      'workspace-power-connector-governance', 'workspace-power-billing', 'power-service-principal-access',
      'power-power-platform-readiness', 'power-power-apps', 'workspace-power-tenant-administration',
      'workspace-power-usage', 'workspace-power-run-logs',
    ]))
  })

  it('gives each workspace link the same label as its destination header', () => {
    for (const group of groups) {
      for (const item of group.items.filter(entry => entry.matchHrefs)) {
        const workspace = NAVIGATION_WORKSPACES.find(entry => `workspace-${entry.id}` === item.id)!
        expect(workspace.label, item.id).toBe(item.label)
      }
    }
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
