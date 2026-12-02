import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  AREAS, INVENTORY, MANUAL_STEPS, PROBES, RESOURCES, SCOPE_EXPECTATIONS,
} from '@/lib/setupVerification/catalog'
import { DEFAULT_PER_PROBE_TIMEOUT_MS, DEFAULT_RUN_DEADLINE_MS } from '@/lib/setupVerification/runner'
import { MIN_INTERVAL_MS } from '@/lib/setupVerification/runGuard'
import { STATUS_LABEL } from '@/lib/setupVerification/reasons'
import { PROBE_STATUSES } from '@/lib/setupVerification/types'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n/g, '\n')
const doc = read('docs', 'LIVE-ACCEPTANCE.md')
/** Prose with line wraps and quote markers removed, so a sentence can be matched wherever it wraps. */
const flat = (text: string) => text.replace(/\n>?\s*/g, ' ').replace(/\s+/g, ' ')
const flatDoc = flat(doc)

/** The same slug rule GitHub uses for the headings this repository writes. */
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
const anchorsOf = (text: string) => new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match => slug(match[1])))

/** Splits the document into its second-level sections, keyed by heading text. */
function sections(): Map<string, string> {
  const parts = doc.split(/^## /m).slice(1)
  return new Map(parts.map(part => [part.split('\n')[0].trim(), part]))
}

const mainOnly = INVENTORY.filter(entry => entry.availability === 'main-only')
const mainOnlyPaths = new Set(mainOnly.flatMap(entry => [...entry.pages, ...entry.apiRoutes]))

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : []
  })
}

describe('docs/LIVE-ACCEPTANCE.md structure', () => {
  it('has a heading for every area, whose anchor is the area id the page links to', () => {
    const headings = anchorsOf(doc)
    for (const area of AREAS) {
      expect(doc, area.title).toContain(`\n## ${area.title}\n`)
      expect(slug(area.title), area.title).toBe(area.id)
      expect(headings.has(area.id), area.id).toBe(true)
    }
  })

  it('gives every area the sections an operator needs, including a results table', () => {
    const all = sections()
    for (const area of AREAS) {
      const text = all.get(area.title) as string
      for (const label of ['**Risk:**', '**Prerequisites**', '**Steps**', '**Expected result', '**Common failures and fixes**', '**Results**']) {
        expect(text, `${area.title} ${label}`).toContain(label)
      }
      expect(text, `${area.title} results table`).toMatch(/\*\*Results\*\*\s+\| Step \| Expected \| Result \| Date \| Who \| Notes \|/)
    }
  })

  it('maps every automated check to the section of its area', () => {
    const all = sections()
    for (const probe of PROBES) {
      const area = AREAS.find(entry => entry.id === probe.area)
      expect(area, probe.id).toBeDefined()
      expect(all.get(area?.title ?? '') ?? '', `${probe.id} in ${area?.title}`).toContain(`\`${probe.id}\``)
      expect(sections().get('Run Setup verification first'), probe.id).toContain(`\`${probe.id}\``)
    }
    for (const step of MANUAL_STEPS) expect(AREAS.some(area => area.id === step.area), step.id).toBe(true)
  })

  it('says plainly that nothing was executed live, and that writes need a disposable environment', () => {
    expect(flatDoc).toContain('Nothing here has been run against a live tenant by the automation')
    expect(doc).toContain('**unverified**')
    expect(flatDoc).toContain('tests for Setup verification, uses fixtures')
    const writes = flat(sections().get('Governance and provider writes') as string)
    expect(writes).toContain('WRITE STEPS')
    expect(writes).toContain('approved, disposable environment')
    expect(writes).toContain('never in a production tenant')
    for (const title of ['Copilot credit reports', 'Managed Apps', 'Assistant inference']) {
      expect(sections().get(title), title).toMatch(/Risk:\*\* .*(async job|write)/i)
    }
  })

  it('states that credit reports are never submitted by Setup verification', () => {
    expect(flatDoc).toMatch(/never submits, polls or downloads a report/i)
    expect(flatDoc).toMatch(/\*\*never submits a report\*\*/)
  })

  it('documents every status the page can show, and the real limits', () => {
    for (const status of PROBE_STATUSES) expect(doc, status).toContain(`**${STATUS_LABEL[status]}**`)
    expect(doc).toContain('**Passed, partial**')
    expect(flatDoc).toContain(`at most ${DEFAULT_RUN_DEADLINE_MS / 1000} seconds`)
    expect(flatDoc).toContain(`every ${MIN_INTERVAL_MS / 1000} seconds`)
    expect(DEFAULT_PER_PROBE_TIMEOUT_MS).toBeLessThan(DEFAULT_RUN_DEADLINE_MS)
  })

  it('describes the Cosmos DB setup with the real names from docs/STORAGE.md', () => {
    const storage = sections().get('Storage restart durability (Redis and Cosmos DB)') as string
    for (const needle of ['audit-logs', 'user-settings', 'drift-snapshots', 'payg-guardrails', '/tenantId', '/userId', '00000000-0000-0000-0000-000000000002', 'readMetadata', 'COSMOS_DB_DATABASE_ID', 'NOT EXECUTED']) {
      expect(storage, needle).toContain(needle)
    }
    expect(read('docs', 'STORAGE.md')).toContain('`audit-logs` (`/tenantId`), `user-settings`')
  })
})

describe('docs/LIVE-ACCEPTANCE.md matches the code', () => {
  it('lists every integration and feature area in the inventory, with its pages, routes and settings', () => {
    for (const entry of INVENTORY) {
      expect(doc, entry.name).toContain(entry.name)
      for (const route of [...entry.pages, ...entry.apiRoutes]) expect(doc, `${entry.id} ${route}`).toContain(`\`${route}\``)
      for (const flag of entry.envFlags) expect(doc, `${entry.id} ${flag}`).toContain(`\`${flag}\``)
      expect(AREAS.some(area => area.id === entry.area), entry.id).toBe(true)
      for (const probe of entry.probes) expect(PROBES.some(candidate => candidate.id === probe), `${entry.id} ${probe}`).toBe(true)
    }
    for (const entry of mainOnly) expect(doc, entry.name).toContain(`${entry.name}`)
    expect(doc.match(/\(on main\)\*\*/g)?.length).toBeGreaterThanOrEqual(mainOnly.length * 2)
  })

  it('inventories every resource the probes request, with the scope names the guide uses', () => {
    const guide = read('docs', 'power-platform-api-permissions.md')
    const permissions = [...Object.values(SCOPE_EXPECTATIONS)].flatMap(entry => entry ? [...entry.required, ...entry.recommended] : [])
    for (const scope of permissions) {
      // Microsoft's published names appear in this guide or in the live-acceptance doc, never invented.
      expect(guide + doc, scope).toContain(scope)
    }
    for (const resource of Object.values(RESOURCES)) {
      if (resource.appId) expect(guide + doc + read('src', 'lib', 'ppToken.ts'), resource.name).toContain(resource.appId)
    }
  })

  it('refers only to pages and API routes that exist, except those that arrive from main', () => {
    const mentioned = new Set([...doc.matchAll(/`(\/(?:api|power-platform|multi-tenant)[^`\s]*)`/g)].map(match => match[1]))
    expect(mentioned.size).toBeGreaterThan(50)
    for (const route of mentioned) {
      if (mainOnlyPaths.has(route)) continue
      // Sample `?view=reports` style links and the dynamic folder names the files use as written.
      const clean = route.split('?')[0]
      const base = clean.startsWith('/api/') ? path.join('src', 'app', ...clean.split('/').filter(Boolean)) : path.join('src', 'app', ...clean.split('/').filter(Boolean))
      const exists = existsSync(path.join(root, base, 'route.ts')) || existsSync(path.join(root, base, 'page.tsx'))
      expect(exists, `${route} should be a real page or route`).toBe(true)
    }
    expect(mentioned.has('/api/admin/setup-verification')).toBe(true)
    expect(mentioned.has('/multi-tenant/admin/setup-verification')).toBe(true)
    expect(existsSync(path.join(root, 'src', 'app', 'api', 'admin', 'setup-verification', 'route.ts'))).toBe(true)
    expect(existsSync(path.join(root, 'src', 'app', 'multi-tenant', 'admin', 'setup-verification', 'page.tsx'))).toBe(true)
  })

  it('names only settings that exist in the environment guide and are read by the code', () => {
    const known = read('.env.example') + read('docs', 'ENVIRONMENT-VARIABLES.md') + read('docs', 'STORAGE.md')
    const code = sourceFiles(path.join(root, 'src')).map(file => readFileSync(file, 'utf8')).join('\n')
    const names = new Set([...doc.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)].map(match => match[1]))
    expect(names.size).toBeGreaterThan(30)
    for (const name of names) {
      expect(known, `${name} is in the environment guide`).toContain(name)
      expect(code, `${name} is read by the code`).toContain(name)
    }
  })
})

describe('links in and to docs/LIVE-ACCEPTANCE.md', () => {
  it('resolve to real files and headings', () => {
    const links = [...doc.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)].map(match => match[1]).filter(target => !/^https?:/.test(target))
    expect(links.length).toBeGreaterThan(15)
    for (const target of links) {
      const [file, anchor] = target.split('#')
      const resolved = file ? path.join(root, 'docs', file) : path.join(root, 'docs', 'LIVE-ACCEPTANCE.md')
      expect(existsSync(resolved), target).toBe(true)
      if (anchor) expect(anchorsOf(readFileSync(resolved, 'utf8')).has(anchor), target).toBe(true)
    }
  })

  it('uses https for every external link, and never points at the original repository', () => {
    const external = [...doc.matchAll(/\]\((https?:[^)\s]+)\)/g)].map(match => match[1])
    expect(external.length).toBeGreaterThan(1)
    for (const target of external) expect(target, target).toMatch(/^https:\/\//)
    expect(doc).not.toMatch(/portal[\s_-]*of[\s_-]*portals/i)
  })

  it('is linked from the README, the reference and the storage guide, and the page links back to real anchors', () => {
    expect(read('README.md')).toContain('docs/LIVE-ACCEPTANCE.md')
    expect(read('docs', 'REFERENCE.md')).toContain('LIVE-ACCEPTANCE.md')
    expect(read('docs', 'STORAGE.md')).toContain('LIVE-ACCEPTANCE.md#storage-restart-durability-redis-and-cosmos-db')
    for (const file of ['README.md', 'docs/REFERENCE.md', 'docs/STORAGE.md']) {
      for (const match of read(...file.split('/')).matchAll(/\(((?:docs\/)?LIVE-ACCEPTANCE\.md)(?:#([\w-]+))?\)/g)) {
        expect(existsSync(path.join(root, 'docs', 'LIVE-ACCEPTANCE.md')), match[0]).toBe(true)
        if (match[2]) expect(anchorsOf(doc).has(match[2]), `${file} -> #${match[2]}`).toBe(true)
      }
    }
  })

  it('uses US English', () => {
    expect(doc).not.toMatch(/\b(behaviour|colour|initialis|organis|recognis|authoris|serialis|centre|catalogue|licence)/i)
  })
})
