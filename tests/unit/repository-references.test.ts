import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../../extraction-manifest.json'
import { DEFAULT_ISSUES_REPO, buildIssueReport, getIssuesRepo } from '@/lib/errorReport'
import { PORTAL_REPO, portalDocUrl } from '@/lib/portalRepo'

const root = path.resolve(import.meta.dirname, '..', '..')

/** The repository this portal was extracted from. It is provenance only. */
const ORIGINAL_NAME = /portal[\s_-]*of[\s_-]*portals/i

/**
 * The only files allowed to name the original repository. Both record where the
 * portal came from; neither sends a user anywhere or sets a default. Add a file
 * here only for the same reason, and say why.
 */
const PROVENANCE_ALLOWLIST: Record<string, string> = {
  'extraction-manifest.json': 'records the source repository and commit the extraction started from',
  'docs/REFERENCE.md': 'states that the portal is an extraction and that the original was left unmodified',
  'tests/unit/repository-references.test.ts': 'this ratchet, which has to spell the name to look for it',
}

const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|zip|gz)$/i

function trackedAndUnignoredFiles(): string[] {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(file => file && !BINARY.test(file) && existsSync(path.join(root, file)))
}

const read = (file: string) => readFileSync(path.join(root, file), 'utf8')

describe('references to the original source repository', () => {
  it('recognizes every spelling a stale reference could take', () => {
    for (const sample of [
      'PortalofPortals',
      'https://github.com/russrimm/PortalofPortals/blob/main/docs/x.md',
      'Portal of Portals',
      'portal-of-portals',
      'PORTAL_OF_PORTALS',
    ]) expect(ORIGINAL_NAME.test(sample), sample).toBe(true)
    expect(ORIGINAL_NAME.test('PowerPlatformPortal')).toBe(false)
  })

  it('appear only in the provenance allowlist', () => {
    const offenders = trackedAndUnignoredFiles().filter(
      file => ORIGINAL_NAME.test(read(file)) && !(file in PROVENANCE_ALLOWLIST),
    )
    expect(offenders).toEqual([])
  })

  it('are still present in every allowlisted file, so the allowlist cannot silently go stale', () => {
    for (const file of Object.keys(PROVENANCE_ALLOWLIST)) {
      expect(ORIGINAL_NAME.test(read(file)), file).toBe(true)
    }
  })

  it('keep the extraction manifest provenance untouched', () => {
    expect(manifest.source).toBe('russrimm/PortalofPortals')
    expect(manifest.sourceCommit).toBe('9c9c8e8a3d0c5794630358877c548536fd9913e3')
  })
})

describe('where the portal sends people', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('defaults issue reports to this repository', () => {
    vi.stubEnv('NEXT_PUBLIC_GITHUB_ISSUES_REPO', '')
    expect(DEFAULT_ISSUES_REPO).toBe(PORTAL_REPO)
    expect(PORTAL_REPO).toBe('russrimm/PowerPlatformPortal')
    expect(getIssuesRepo()).toBe(PORTAL_REPO)
    expect(buildIssueReport({ error: new Error('boom') }).url)
      .toMatch(/^https:\/\/github\.com\/russrimm\/PowerPlatformPortal\/issues\/new\?/)
  })

  it('still lets NEXT_PUBLIC_GITHUB_ISSUES_REPO override the default', () => {
    vi.stubEnv('NEXT_PUBLIC_GITHUB_ISSUES_REPO', ' contoso/portal-fork ')
    expect(getIssuesRepo()).toBe('contoso/portal-fork')
    expect(buildIssueReport({ error: new Error('boom') }).url).toContain('https://github.com/contoso/portal-fork/issues/new?')
  })

  it('ignores an override that is not owner/repo', () => {
    vi.stubEnv('NEXT_PUBLIC_GITHUB_ISSUES_REPO', 'not-a-repo')
    expect(getIssuesRepo()).toBe(PORTAL_REPO)
  })

  it('builds documentation links on this repository', () => {
    expect(portalDocUrl('LIVE-ACCEPTANCE.md', 'assistant-inference'))
      .toBe('https://github.com/russrimm/PowerPlatformPortal/blob/main/docs/LIVE-ACCEPTANCE.md#assistant-inference')
    expect(portalDocUrl('STORAGE.md')).toBe('https://github.com/russrimm/PowerPlatformPortal/blob/main/docs/STORAGE.md')
  })

  it('links only to documents and headings that exist in docs/', () => {
    const slug = (heading: string) =>
      heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
    const anchorsIn = (file: string) =>
      new Set([...read(path.join('docs', file)).matchAll(/^#{1,6}\s+(.+)$/gm)].map(match => slug(match[1])))

    const links: Array<{ source: string; file: string; anchor?: string }> = []
    for (const source of trackedAndUnignoredFiles().filter(file => /^src\/.*\.(ts|tsx)$/.test(file))) {
      const text = read(source)
      for (const match of text.matchAll(/portalDocUrl\(\s*'([^']+)'(?:\s*,\s*'([^']+)')?\s*\)/g))
        links.push({ source, file: match[1], anchor: match[2] })
      for (const match of text.matchAll(/github\.com\/russrimm\/PowerPlatformPortal\/blob\/main\/docs\/([\w.-]+)(?:#([\w-]+))?/g))
        links.push({ source, file: match[1], anchor: match[2] })
    }

    expect(links.length).toBeGreaterThanOrEqual(1)
    for (const { source, file, anchor } of links) {
      expect(existsSync(path.join(root, 'docs', file)), `${source} links to docs/${file}`).toBe(true)
      if (anchor) expect(anchorsIn(file).has(anchor), `${source} links to docs/${file}#${anchor}`).toBe(true)
    }
  })
})
