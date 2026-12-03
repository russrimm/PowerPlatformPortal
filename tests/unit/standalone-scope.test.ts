import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import manifest from '../../extraction-manifest.json'
import AREAS, { type NavChild } from '@/app/graph-explorer/nav-areas'
import { ROUTES } from '@/lib/route-registry'
import { NAVIGATION_WORKSPACES } from '@/lib/navigation-workspaces'
import { mapAreasToNavGroups } from '@/components/nav/navModel'
import { resolveNavScopesFromClaims, ALL_NAV_SCOPES } from '@/lib/navPermissions'

const root = path.resolve(import.meta.dirname, '..', '..')
// The manifest hashes were recorded from Windows (CRLF) checkouts. Hash the CRLF form of
// each text file so the same content verifies on LF checkouts such as CI.
function fileHash(file: string): string {
  const crlf = readFileSync(path.join(root, file), 'latin1').replace(/\r?\n/g, '\r\n')
  return createHash('sha256').update(crlf, 'latin1').digest('hex')
}
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name)
    return entry.isDirectory() ? files(full) : [full]
  })
}
function routes(directory: string, convention: string): string[] {
  return files(path.join(root, 'src', 'app', directory))
    .filter(file => path.basename(file) === convention)
    .map(file => '/' + path.relative(path.join(root, 'src', 'app'), path.dirname(file)).replaceAll('\\', '/'))
    .sort()
}
const supplementalApis = [
  '/api/admin/setup-verification',
  '/api/admin/storage-health',
  '/api/agents/analyze-instructions',
  '/api/audit-log-queries', '/api/audit-log-queries/[queryId]', '/api/audit-log-queries/[queryId]/records',
  '/api/auth/[...nextauth]', '/api/auth/check', '/api/auth/force-clear', '/api/auth/force-signout', '/api/auth/session-debug',
  '/api/azure/subscriptions', '/api/chat',
  '/api/graph/get-users-by-ids', '/api/graph/groups', '/api/graph/me', '/api/graph/me/photo',
  '/api/graph/organizational-branding/logo', '/api/graph/presence', '/api/graph/tenant-info',
  '/api/graph/users', '/api/graph/users/[id]', '/api/graph/users/by-id', '/api/groups',
  '/api/hitl/requests', '/api/hitl/requests/$subscriptions', '/api/hitl/requests/[id]', '/api/hitl/requests/[id]/respond',
  '/api/managed-apps', '/api/managed-apps/[id]', '/api/managed-apps/[id]/deploy', '/api/managed-apps/config',
  '/api/multi-tenant/active-tenant', '/api/multi-tenant/audit', '/api/multi-tenant/lighthouse/discover',
  '/api/multi-tenant/roles', '/api/multi-tenant/tenants', '/api/multi-tenant/tenants/[tenantId]',
  '/api/multi-tenant/tenants/[tenantId]/health-check', '/api/search/global', '/api/user-settings', '/api/users',
].sort()

describe('standalone Power Platform extraction', () => {
  it('preserves every original page and API route, plus the new overview and documented additions', () => {
    expect(manifest.pages).toHaveLength(64)
    expect(manifest.apiRoutes).toHaveLength(255)
    expect(routes('power-platform', 'page.tsx'))
      .toEqual(['/power-platform', ...manifest.pages, ...manifest.standaloneAdditions.pages].sort())
    expect(routes(path.join('api', 'power-platform'), 'route.ts'))
      .toEqual([...manifest.apiRoutes, ...manifest.standaloneAdditions.apiRoutes].sort())
  })

  it('retains original implementations and visuals except documented standalone fixes', () => {
    const standaloneHashes: Record<string, string> = manifest.standaloneHashes
    for (const [file, hash] of Object.entries(manifest.preservedHashes)) {
      expect(fileHash(file), file).toBe(standaloneHashes[file] ?? hash)
    }
    for (const [file, hash] of Object.entries(standaloneHashes)) {
      expect(fileHash(file), file).toBe(hash)
    }
  })

  it('retains the original global styles and light/dark/system theme implementation', () => {
    for (const [file, hash] of Object.entries(manifest.themeHashes)) {
      expect(fileHash(file), file).toBe(hash)
    }
  })

  it('exposes only Power Platform pages and necessary account/tenant support', () => {
    const pages = routes('', 'page.tsx').filter(route => !route.startsWith('/power-platform'))
    expect(pages).toEqual(['/', '/force-signout', '/multi-tenant/admin', '/multi-tenant/admin/setup-verification', '/profile', '/signout'])
    expect(routes('api', 'route.ts').filter(route => !route.startsWith('/api/power-platform/')))
      .toEqual(supplementalApis)
  })

  it('keeps every navigation, catalog, and workspace link within scope', () => {
    expect(AREAS.map(area => area.name)).toEqual(['Power Platform'])
    const inspect = (items: NavChild[]) => {
      for (const item of items) {
        if (item.href) {
          expect(item.href).toMatch(/^\/power-platform(?:\/|$)/)
          expect(existsSync(path.join(root, 'src', 'app', item.href, 'page.tsx')), item.href).toBe(true)
        }
        if (item.children) inspect(item.children)
      }
    }
    AREAS.forEach(area => inspect(area.subpages ?? []))
    expect(mapAreasToNavGroups(AREAS).map(group => group.label)).toEqual([
      'Agents', 'Environments & releases', 'Apps & flows', 'Dataverse & security',
      'Governance & audit', 'Costs, capacity & usage',
    ])
    expect(Object.keys(ROUTES).every(route =>
      route.startsWith('/power-platform') || ['/', '/profile', '/signout', '/force-signout', '/multi-tenant/admin', '/multi-tenant/admin/setup-verification'].includes(route),
    )).toBe(true)
    for (const workspace of NAVIGATION_WORKSPACES) {
      expect(workspace.members.every(href => href.startsWith('/power-platform'))).toBe(true)
      expect(workspace.views.every(view => view.href.startsWith('/power-platform'))).toBe(true)
    }
    const breadcrumb = readFileSync(path.join(root, 'src', 'app', 'components', 'Breadcrumb.tsx'), 'utf8')
    for (const [, href] of breadcrumb.matchAll(/href="([^"]+)"/g)) {
      expect(Object.hasOwn(ROUTES, href), `Breadcrumb link ${href}`).toBe(true)
      expect(existsSync(path.join(root, 'src', 'app', href, 'page.tsx')), href).toBe(true)
    }
  })

  it('preserves the original Power Platform role visibility without other workload scopes', () => {
    expect(ALL_NAV_SCOPES).toEqual(['powerPlatform'])
    for (const role of [
      '62e90394-69f5-4237-9190-012177145e10', 'f2ef992c-3afb-46b9-b7cf-a126ee74c451',
      '11648597-926c-4cf3-9c36-bcebb0ba8dcc', '44367163-eba1-44c3-98af-f5787879f96a',
    ]) expect(resolveNavScopesFromClaims({ directoryRoles: [role] })).toEqual(['powerPlatform'])
    expect(resolveNavScopesFromClaims({ directoryRoles: ['3a2c62db-5318-420d-8d74-23affee5d9d5'] })).toEqual([])
    expect(resolveNavScopesFromClaims({ appRoles: ['PortalAdmin'] })).toBeNull()
    expect(resolveNavScopesFromClaims({})).toBeNull()
  })

  it('limits assistant definitions and dispatch cases to Power Platform and Dataverse', () => {
    const file = path.join(root, 'src', 'app', 'api', 'chat', 'route.ts')
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const tools: string[] = []
    const cases: string[] = []
    function inspect(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'TOOLS') {
        const collectNames = (child: ts.Node) => {
          if (ts.isPropertyAssignment(child) && child.name.getText(source) === 'name' && ts.isStringLiteral(child.initializer))
            tools.push(child.initializer.text)
          ts.forEachChild(child, collectNames)
        }
        ts.forEachChild(node, collectNames)
      }
      if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) cases.push(node.expression.text)
      ts.forEachChild(node, inspect)
    }
    inspect(source)
    expect(tools.length).toBeGreaterThan(8)
    expect(tools.every(name => /^(pa_|dv_)/.test(name))).toBe(true)
    expect(cases.every(name => /^(pa_|dv_)/.test(name))).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('TOOLS.some(tool => tool.function.name === name)')
  })
})
