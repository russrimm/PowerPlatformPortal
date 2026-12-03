import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..', '..')

function routeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) return routeFiles(full)
    return entry.name === 'route.ts' ? [full] : []
  })
}

// Every string literal that follows a Cache-Control key in a route handler.
function cacheControlValues(source: string): string[] {
  return [...source.matchAll(/['"]cache-control['"]\s*[:,]\s*['"`]([^'"`]+)['"`]/gi)].map(match => match[1])
}

describe('API cache headers', () => {
  it('never lets an API route mark an authenticated response public or shared-cacheable', () => {
    // API responses carry one user's tenant data. A shared cache (CDN, reverse proxy) that is
    // told `public` or `s-maxage` may store the response and replay it to a different user.
    // Use `private, max-age=N` to allow browser caching, or `private, no-store`.
    const offenders: string[] = []
    for (const file of routeFiles(path.join(root, 'src', 'app', 'api'))) {
      for (const value of cacheControlValues(readFileSync(file, 'utf8'))) {
        if (/\b(public|s-maxage)\b/i.test(value)) offenders.push(`${path.relative(root, file)}: ${value}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('finds the Cache-Control values it is meant to police', () => {
    expect(cacheControlValues(`headers: { 'Cache-Control': 'public, max-age=600' }`)).toEqual(['public, max-age=600'])
    expect(cacheControlValues(`headers.set("Cache-Control", "private, no-store")`)).toEqual(['private, no-store'])
    expect(cacheControlValues(`return Response.json(body, { headers: { 'cache-control': 'private, max-age=300' } })`)).toEqual([
      'private, max-age=300',
    ])
  })
})
