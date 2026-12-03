import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import PowerPlatformIcon from '@/app/components/PowerPlatformIcon'

const root = path.resolve(import.meta.dirname, '..', '..')

/**
 * Every file allowed under public/. Next.js serves public/ as-is, so anything listed here ships
 * to every deployment. Add a file only if the application needs it and its terms allow
 * redistribution (see docs/ASSETS-AND-TRADEMARKS.md); say which in the value.
 */
const ALLOWED_PUBLIC_FILES: Record<string, string> = {
  'public/portal-icon.svg': 'original neutral browser tab icon drawn for this project (src/app/layout.tsx)',
}

/** Root-relative asset paths built at run time. Empty on purpose: build paths from a closed list instead. */
const DYNAMIC_ASSET_REFERENCES: string[] = []

const ASSET_EXTENSION = '(?:svg|png|jpe?g|gif|webp|avif|ico|webmanifest)'
const STATIC_ASSET = new RegExp(`(["'\`])(\\/(?!\\/)[^"'\`\\s$<>{}()]+?\\.${ASSET_EXTENSION})(?:[?#][^"'\`\\s]*)?\\1`, 'gi')
const CSS_ASSET = new RegExp(`url\\(\\s*["']?(\\/(?!\\/)[^"')\\s]+?\\.${ASSET_EXTENSION})(?:[?#][^"')\\s]*)?["']?\\s*\\)`, 'gi')
const DYNAMIC_ASSET = new RegExp(`\`(\\/(?!\\/)[^\`\\n]*\\$\\{[^\`\\n]*\\.${ASSET_EXTENSION})(?:[?#][^\`\\n]*)?\``, 'gi')
const PUBLIC_DIRECTORY_READ = /(?:join|resolve|readFile\w*|readdir\w*|createReadStream)\([^\n]*?['"`]public['"`/]|process\.cwd\(\)[^\n]*\/public\b/g

function gitFiles(...paths: string[]): string[] {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...paths], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(file => file && existsSync(path.join(root, file)))
}

interface Reference { file: string; line: number; target: string }

/** Root-relative asset references in one source file: literal paths, CSS url(), and template-built paths. */
function assetReferences(file: string, text: string): { literal: Reference[]; dynamic: Reference[]; fsReads: Reference[] } {
  const literal: Reference[] = []
  const dynamic: Reference[] = []
  const fsReads: Reference[] = []
  const lineOf = (index: number) => text.slice(0, index).split('\n').length
  for (const match of text.matchAll(STATIC_ASSET)) literal.push({ file, line: lineOf(match.index), target: match[2] })
  for (const match of text.matchAll(CSS_ASSET)) literal.push({ file, line: lineOf(match.index), target: match[1] })
  for (const match of text.matchAll(DYNAMIC_ASSET)) dynamic.push({ file, line: lineOf(match.index), target: match[1] })
  for (const match of text.matchAll(PUBLIC_DIRECTORY_READ)) fsReads.push({ file, line: lineOf(match.index), target: match[0] })
  return { literal, dynamic, fsReads }
}

const describeReference = ({ file, line, target }: Reference) => `${file}:${line} ${target}`

describe('files under public/', () => {
  const publicFiles = gitFiles('public')

  it('are limited to the explicit allowlist, so no brand or icon asset family can be added unreviewed', () => {
    const unlisted = publicFiles.filter(file => !(file in ALLOWED_PUBLIC_FILES))
    const directories = [...new Set(unlisted.map(file => path.posix.dirname(file)))].sort()
    expect(directories, 'public/ directories holding files that are not in ALLOWED_PUBLIC_FILES').toEqual([])
    expect(unlisted).toEqual([])
  })

  it('are all still present, so the allowlist cannot silently go stale', () => {
    for (const file of Object.keys(ALLOWED_PUBLIC_FILES)) expect(publicFiles, file).toContain(file)
  })

  it('contain no raster or vendor-named asset', () => {
    expect(publicFiles.filter(file => /\.(png|jpe?g|gif|webp|avif|ico)$/i.test(file))).toEqual([])
  })
})

describe('references to public/ files', () => {
  const sourceFiles = gitFiles('src').filter(file => /\.(tsx?|css|scss)$/i.test(file))
  const references = sourceFiles.map(file => assetReferences(file, readFileSync(path.join(root, file), 'utf8')))

  it('recognizes every shape a reference could take', () => {
    const sample = [
      '<img src="/missing.svg" />',
      "const a = '/icons/azure/vm.png'",
      'background: url(/brand/logo.svg);',
      'src={`/icons/${name}.svg`}',
      "path.join(process.cwd(), 'public', 'x')",
      "const visibility = site.siteVisibility === 'public'",
    ].join('\n')
    const found = assetReferences('sample.tsx', sample)
    expect(found.literal.map(reference => reference.target)).toEqual(['/missing.svg', '/icons/azure/vm.png', '/brand/logo.svg'])
    expect(found.dynamic.map(reference => reference.target)).toEqual(['/icons/${name}.svg'])
    expect(found.fsReads).toHaveLength(1)
    const external = assetReferences('sample.tsx', "const u = 'https://cdn.example.com/icon.png'; const d = `data:image/png;base64,${x}`")
    expect(external.literal).toEqual([])
    expect(external.dynamic).toEqual([])
  })

  it('point only at files that exist under public/', () => {
    const missing = references
      .flatMap(found => found.literal)
      .filter(reference => !existsSync(path.join(root, 'public', reference.target.slice(1))))
      .map(describeReference)
    expect(missing).toEqual([])
  })

  it('point only at allowlisted files', () => {
    const unlisted = references
      .flatMap(found => found.literal)
      .filter(reference => !(`public${reference.target}` in ALLOWED_PUBLIC_FILES))
      .map(describeReference)
    expect(unlisted).toEqual([])
  })

  it('are never assembled at run time, which would hide them from this guard', () => {
    const dynamic = references.flatMap(found => found.dynamic).filter(reference => !DYNAMIC_ASSET_REFERENCES.includes(reference.target))
    expect(dynamic.map(describeReference)).toEqual([])
  })

  it('never read the public directory from the file system', () => {
    expect(references.flatMap(found => found.fsReads).map(describeReference)).toEqual([])
  })
})

describe('icons that replaced bundled brand images', () => {
  const source = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8')

  it('render the Power Platform area icon as an inline glyph that takes its size and color from the caller', () => {
    const html = renderToStaticMarkup(createElement(PowerPlatformIcon, { className: 'h-5 w-5', 'aria-hidden': true }))
    expect(html).toMatch(/^<svg\b/)
    expect(html).toContain('class="h-5 w-5"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('stroke="currentColor"')
    expect(html).not.toMatch(/<img\b/)
  })

  it('draw the Teams chat links as glyphs that keep an accessible name', () => {
    const appsPage = source('src', 'app', 'power-platform', 'apps', 'page.tsx')
    expect(appsPage).toContain('aria-label={`Chat with ${ownerName || \'owner\'} in Teams (opens in a new tab)`}')
    const appsModal = source('src', 'app', 'power-platform', 'environments', 'components', 'AppsModal.tsx')
    expect(appsModal).toContain('aria-label={`Chat with ${displayName} in Teams (opens in a new tab)`}')
    for (const text of [appsPage, appsModal]) expect(text).not.toContain('/teams.svg')
  })

  it('point the browser tab icon at the original icon in public/', () => {
    expect(source('src', 'app', 'layout.tsx')).toContain('icons: { icon: "/portal-icon.svg" }')
  })
})
