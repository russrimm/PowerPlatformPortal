import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')

const markdownFiles = [
  ...readdirSync(root).filter(name => /\.md$/i.test(name)),
  ...readdirSync(path.join(root, 'docs')).filter(name => /\.md$/i.test(name)).map(name => `docs/${name}`),
  '.github/pull_request_template.md',
].sort()

/** Remove fenced and inline code, so example links and paths in code are not checked as links. */
function prose(text: string): string {
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '')
}

// GitHub's heading anchors: lower case, drop punctuation, spaces to hyphens, repeats get -1, -2.
function anchorsOf(file: string): Set<string> {
  const anchors = new Set<string>()
  const seen = new Map<string, number>()
  for (const match of prose(read(file)).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const text = match[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_]/g, '')
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    anchors.add(count === 0 ? base : `${base}-${count}`)
  }
  return anchors
}

const anchorCache = new Map<string, Set<string>>()
const anchors = (file: string) => {
  if (!anchorCache.has(file)) anchorCache.set(file, anchorsOf(file))
  return anchorCache.get(file)!
}

describe('documentation links', () => {
  it('finds the documents it is meant to guard', () => {
    for (const file of ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/REFERENCE.md', 'docs/STORAGE.md']) {
      expect(markdownFiles, file).toContain(file)
    }
  })

  it('points every relative link at a file and heading that exist', () => {
    const broken: string[] = []
    for (const file of markdownFiles) {
      const text = prose(read(file))
      for (const match of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = match[1]
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
        const [pathPart, anchor] = target.split('#')
        const resolved = pathPart
          ? path.posix.normalize(path.posix.join(path.posix.dirname(file), decodeURIComponent(pathPart)))
          : file
        if (resolved.startsWith('..') || !existsSync(path.join(root, resolved))) {
          broken.push(`${file} -> ${target} (missing file)`)
          continue
        }
        if (anchor && /\.md$/i.test(resolved) && !anchors(resolved).has(anchor.toLowerCase())) {
          broken.push(`${file} -> ${target} (missing heading)`)
        }
      }
    }
    expect(broken).toEqual([])
  })

  it('contains no local machine paths', () => {
    const offenders = markdownFiles.filter(file => /\b[A-Z]:\\(?:repos|Users)\\/i.test(read(file)))
    expect(offenders).toEqual([])
  })

  it('recognizes broken links, so the check cannot silently pass', () => {
    expect(anchorsOf('docs/STORAGE.md').has('single-writer-file-stores')).toBe(true)
    expect(anchorsOf('docs/STORAGE.md').has('no-such-heading')).toBe(false)
  })
})
