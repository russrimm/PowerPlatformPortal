import { describe, expect, it, vi } from 'vitest'

import {
  CATALOG_LIMITS,
  CatalogUpstreamError,
  catalogUrl,
  decodeCatalogSnapshot,
  encodeCatalogSnapshot,
  loadConnectorCatalog,
} from '@/lib/power-platform/connectorCatalogLoader'
import type { RawCatalogConnector } from '@/lib/power-platform/connectorCatalog'

const ORIGIN = 'https://api.powerapps.com'
const ADMIN_PATH = '/providers/Microsoft.PowerApps/scopes/admin/apis'
const noSleep = async () => undefined

function raw(n: number, overrides: Partial<NonNullable<RawCatalogConnector['properties']>> = {}): RawCatalogConnector {
  return {
    id: `/providers/Microsoft.PowerApps/apis/shared_demo${n}`,
    name: `shared_demo${n}`,
    type: 'Microsoft.PowerApps/apis',
    properties: {
      displayName: `Demo Connector ${n}`,
      iconUri: `https://icons.example.test/demo${n}/icon.png`,
      publisher: n % 3 === 0 ? 'Contoso Labs' : 'Microsoft',
      tier: n % 4 === 0 ? 'Premium' : 'Standard',
      description: `Demo connector number ${n} for tests.`,
      ...overrides,
    },
  }
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => raw(from + i))

type Reply = { status?: number; body?: unknown }

/** Serves each request from `replies` in order and records the URL and Authorization header of every call. */
function fakeFetch(replies: Reply[]) {
  const calls: Array<{ url: string; authorization: string | null }> = []
  let index = 0
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') })
    const reply = replies[Math.min(index, replies.length - 1)]!
    index += 1
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { impl, calls }
}

const load = (replies: Reply[], extra: Partial<Parameters<typeof loadConnectorCatalog>[0]> = {}) => {
  const fake = fakeFetch(replies)
  const run = loadConnectorCatalog({ token: 'test-token', fetchImpl: fake.impl, sleep: noSleep, ...extra })
  return { ...fake, run }
}

describe('connector catalog loader: paging', () => {
  it('follows the continuation link across pages, in either spelling, and drops duplicates', async () => {
    const { run, calls } = load([
      { body: { value: range(1, 3), nextLink: `${ORIGIN}${ADMIN_PATH}?page=2` } },
      { body: { value: [...range(3, 5), raw(2)], '@odata.nextLink': `${ADMIN_PATH}?page=3` } },
      { body: { value: [...range(6, 7), raw(1)] } },
    ])
    const result = await run

    expect(calls).toHaveLength(3)
    expect(result.complete).toBe(true)
    expect(result.partialReason).toBeUndefined()
    expect(result.pagesFetched).toBe(3)
    expect(result.source).toBe('admin')
    expect(result.received).toBe(10)
    expect(result.duplicatesRemoved).toBe(3)
    expect(result.connectors.map(connector => connector.name)).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map(n => `shared_demo${n}`),
    )
  })

  it('sends the delegated token only to the Power Apps origin and refuses a link that leaves it', async () => {
    const { run, calls } = load([
      { body: { value: range(1, 2), nextLink: 'https://attacker.example.test/providers/Microsoft.PowerApps/apis?page=2' } },
    ])
    const result = await run

    expect(calls).toHaveLength(1)
    expect(calls.every(call => new URL(call.url).origin === ORIGIN)).toBe(true)
    expect(result.complete).toBe(false)
    expect(result.partialReason).toBe('link_rejected')
    expect(result.connectors).toHaveLength(2)
  })

  it('keeps what it read and says a later page failed instead of discarding the list', async () => {
    const { run, calls } = load([
      { body: { value: range(1, 4), nextLink: `${ADMIN_PATH}?page=2` } },
      { body: { value: range(5, 8), nextLink: `${ADMIN_PATH}?page=3` } },
      { status: 500, body: { error: 'upstream detail that must not leak' } },
    ])
    const result = await run

    // Page 3 is attempted twice: the first try and one retry.
    expect(calls).toHaveLength(4)
    expect(result.complete).toBe(false)
    expect(result.partialReason).toBe('page_failed')
    expect(result.pagesFetched).toBe(2)
    expect(result.connectors).toHaveLength(8)
  })

  it('stops at the page, connector and time limits and reports which one it hit', async () => {
    const pages = (count: number) => Array.from({ length: count }, (_, i) => ({
      body: { value: range(i * 3 + 1, i * 3 + 3), nextLink: `${ADMIN_PATH}?page=${i + 2}` },
    }))

    const pageCapped = await load(pages(5), { limits: { maxPages: 2 } }).run
    expect(pageCapped).toMatchObject({ complete: false, partialReason: 'page_cap', pagesFetched: 2 })
    expect(pageCapped.connectors).toHaveLength(6)

    const itemCapped = await load(pages(5), { limits: { maxItems: 4 } }).run
    expect(itemCapped).toMatchObject({ complete: false, partialReason: 'item_cap' })
    expect(itemCapped.connectors).toHaveLength(4)

    let clock = 0
    const timedOut = await load(pages(5), {
      limits: { timeBudgetMs: 1_000 },
      now: () => (clock += 600),
    }).run
    expect(timedOut).toMatchObject({ complete: false, partialReason: 'time_cap' })
    expect(timedOut.pagesFetched).toBeLessThan(5)
  })

  it('treats a catalog that ends exactly at a limit as complete, not partial', async () => {
    const result = await load([{ body: { value: range(1, 3) } }], { limits: { maxPages: 1, maxItems: 3 } }).run
    expect(result).toMatchObject({ complete: true, pagesFetched: 1 })
    expect(result.partialReason).toBeUndefined()
  })
})

describe('connector catalog loader: sources and failures', () => {
  it('falls back to the default-environment list when the admin list is not enabled', async () => {
    const { run, calls } = load([
      { status: 404, body: {} },
      { body: { value: range(1, 3) } },
    ])
    const result = await run

    expect(result.source).toBe('default-environment')
    expect(result.complete).toBe(true)
    expect(new URL(calls[0]!.url).pathname).toBe(ADMIN_PATH)
    expect(new URL(calls[1]!.url).pathname).toBe('/providers/Microsoft.PowerApps/apis')
    expect(new URL(calls[1]!.url).searchParams.get('$filter')).toBe("environment eq '~Default'")
  })

  it('falls back when the admin list answers 200 with nothing', async () => {
    const result = await load([{ body: { value: [] } }, { body: { value: range(1, 2) } }]).run
    expect(result.source).toBe('default-environment')
    expect(result.connectors).toHaveLength(2)
  })

  it('does not fall back once the admin list returned connectors, even when it stops early', async () => {
    const { run, calls } = load([
      { body: { value: range(1, 2), nextLink: `${ADMIN_PATH}?page=2` } },
      { status: 500 },
    ])
    const result = await run
    expect(result.source).toBe('admin')
    expect(result.partialReason).toBe('page_failed')
    expect(calls.every(call => new URL(call.url).pathname === ADMIN_PATH)).toBe(true)
  })

  it('throws the fallback error when the admin list is simply not enabled, and the admin error otherwise', async () => {
    await expect(load([{ status: 404 }, { status: 500 }]).run)
      .rejects.toMatchObject({ name: 'CatalogUpstreamError', status: 500 })
    await expect(load([{ status: 403 }, { status: 500 }]).run)
      .rejects.toMatchObject({ name: 'CatalogUpstreamError', status: 403 })
    await expect(load([{ status: 403 }, { status: 403 }]).run).rejects.toBeInstanceOf(CatalogUpstreamError)
  })

  it('never puts the upstream body in the error it throws', async () => {
    const error = await load([{ status: 500, body: { detail: 'secret upstream detail' } }]).run.catch(caught => caught)
    expect(String(error.message)).not.toContain('secret upstream detail')
  })

  it('asks for the admin catalog first with the documented parameters', () => {
    const url = new URL(catalogUrl('admin'))
    expect(url.origin + url.pathname).toBe(`${ORIGIN}${ADMIN_PATH}`)
    expect(url.searchParams.get('api-version')).toBe('2016-11-01')
    expect(url.searchParams.get('$filter')).toBeNull()
  })

  it('keeps room above the 1,600+ connectors a tenant lists today', () => {
    expect(CATALOG_LIMITS.maxItems).toBeGreaterThanOrEqual(3_000)
  })
})

describe('connector catalog cache encoding', () => {
  // Deterministic filler so the sample compresses like prose, not like a repeated string.
  function sentence(seed: number): string {
    const words = ['connect', 'manage', 'records', 'files', 'send', 'approve', 'sync', 'search', 'create', 'update', 'items', 'tables', 'events', 'users', 'reports']
    let value = seed * 2654435761 % 4294967296
    return Array.from({ length: 28 }, () => {
      value = (value * 1664525 + 1013904223) % 4294967296
      return words[value % words.length]
    }).join(' ')
  }

  it('fits a 2,000-connector catalog under the 1 MB cache entry limit that the plain JSON exceeds', () => {
    const connectors = Array.from({ length: 2_000 }, (_, i) => ({
      id: `/providers/Microsoft.PowerApps/apis/shared_demo${i}`,
      name: `shared_demo${i}`,
      displayName: `Demo Connector ${i}`,
      iconUri: `https://icons.example.test/releases/v1.0.${i}/1.0.${i}.${i * 7}/demo${i}/icon.png`,
      publisher: `Publisher ${i % 120}`,
      tier: i % 4 === 0 ? 'Premium' : 'Standard',
      capabilities: ['actions'],
      description: sentence(i),
      createdTime: '2024-05-01T10:15:30.0000000Z',
      changedTime: '2025-06-02T11:16:31.0000000Z',
    }))
    const snapshot = { connectors, complete: true, pagesFetched: 4, received: 2_000, duplicatesRemoved: 0, source: 'admin' as const }

    expect(Buffer.byteLength(JSON.stringify(snapshot), 'utf8')).toBeGreaterThan(1_000_000)
    const encoded = encodeCatalogSnapshot(snapshot)
    expect(Buffer.byteLength(encoded, 'utf8')).toBeLessThan(1_000_000)
    expect(decodeCatalogSnapshot(encoded)).toEqual(snapshot)
  })

  it('rejects a stored value that is not a catalog', () => {
    expect(decodeCatalogSnapshot(undefined)).toBeNull()
    expect(decodeCatalogSnapshot('not base64 gzip')).toBeNull()
    expect(decodeCatalogSnapshot(encodeCatalogSnapshot({ connectors: [] } as never))).toBeNull()
  })
})
