import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchWithRetry } from '@/lib/graphFetch'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('provider retry windows', () => {
  it.each([undefined, 1024])('returns a long throttling response intact rather than retrying too early (body limit %s)', async maxResponseBytes => {
    const fetch = vi.fn().mockImplementation(() => Response.json(
      { error: 'Throttled' }, { status: 429, headers: { 'Retry-After': '120' } },
    ))
    vi.stubGlobal('fetch', fetch)
    const pending = fetchWithRetry('https://api.powerplatform.com/read-only-query', {}, {
      maxAttempts: 2, maxDelayMs: 60_000, maxResponseBytes, recordDiagnostics: false,
    })
    await vi.runAllTimersAsync()
    const response = await pending
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('120')
    expect(await response.json()).toEqual({ error: 'Throttled' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('honors a zero Retry-After without substituting an exponential delay', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(Response.json({ recovered: true }))
    vi.stubGlobal('fetch', fetch)
    const pending = fetchWithRetry('https://api.powerplatform.com/query', {}, {
      baseDelayMs: 5000, recordDiagnostics: false,
    })
    await vi.advanceTimersByTimeAsync(1)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(await (await pending).json()).toEqual({ recovered: true })
  })

  it('cancels retry sleep when the caller leaves the report', async () => {
    const fetch = vi.fn().mockImplementation(() => Response.json(
      {}, { status: 503, headers: { 'Retry-After': '10' } },
    ))
    vi.stubGlobal('fetch', fetch)
    const controller = new AbortController()
    const pending = fetchWithRetry('https://api.powerplatform.com/query', { signal: controller.signal }, {
      recordDiagnostics: false,
    })
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(1)
    controller.abort()
    await rejected
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
