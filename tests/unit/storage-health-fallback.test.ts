import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const logs = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: logs }))

import {
  _resetStorageStateForTests,
  getObservedStates,
  noteRedisBackedMode,
  recordStorageFailure,
  recordStorageMode,
  recordStorageSuccess,
} from '@/lib/storageHealth/stateTracker'

const everything = () => JSON.stringify([...logs.warn.mock.calls, ...logs.info.mock.calls])

beforeEach(() => {
  _resetStorageStateForTests()
  logs.warn.mockClear()
  logs.info.mockClear()
})
afterEach(() => _resetStorageStateForTests())

describe('fallback visibility', () => {
  it('logs a fallback once per state change instead of on every request', () => {
    for (let i = 0; i < 50; i += 1) recordStorageMode('sessions', 'fallback', 'backend_unavailable')
    expect(logs.warn).toHaveBeenCalledTimes(1)
    expect(logs.warn.mock.calls[0][0]).toContain('sessions')
    expect(logs.warn.mock.calls[0][0]).toContain('lost on restart')

    for (let i = 0; i < 50; i += 1) recordStorageMode('sessions', 'primary')
    expect(logs.info).toHaveBeenCalledTimes(1)

    recordStorageMode('sessions', 'fallback', 'backend_unavailable')
    expect(logs.warn).toHaveBeenCalledTimes(2)
  })

  it('does not log when the shared store was healthy from the first observation', () => {
    recordStorageMode('rate-limits', 'primary')
    recordStorageMode('rate-limits', 'primary')
    expect(logs.warn).not.toHaveBeenCalled()
    expect(logs.info).not.toHaveBeenCalled()
  })

  it('exposes the current mode, when it began and why', () => {
    recordStorageMode('sessions', 'fallback', 'backend_unavailable')
    const [state] = getObservedStates()
    expect(state).toMatchObject({ component: 'sessions', mode: 'fallback', reason: 'backend_unavailable', failing: false })
    expect(Date.parse(state.since)).not.toBeNaN()
  })

  it('only tracks a Redis-backed component when Redis is expected in this runtime', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('REDIS_URL', '')
    vi.stubEnv('AZURE_REDIS_CONNECTION_STRING', '')
    vi.stubEnv('AZURE_REDIS_HOST', '')
    noteRedisBackedMode('sessions', false)
    expect(getObservedStates()).toEqual([])

    vi.stubEnv('REDIS_URL', 'redis://cache.example.test:6379')
    vi.stubEnv('NODE_ENV', 'development')
    noteRedisBackedMode('sessions', false)
    expect(getObservedStates()).toEqual([])

    vi.stubEnv('NODE_ENV', 'production')
    noteRedisBackedMode('sessions', false)
    expect(getObservedStates()[0]).toMatchObject({ component: 'sessions', mode: 'fallback' })
  })

  it('reports a runtime write failure once, with a safe reason, and a recovery once', () => {
    const forbidden = Object.assign(new Error('403 on https://myaccount.documents.azure.com/ key=abc'), { code: 403 })
    for (let i = 0; i < 20; i += 1) recordStorageFailure('audit', forbidden)
    expect(logs.warn).toHaveBeenCalledTimes(1)
    expect(everything()).toContain('forbidden')
    expect(everything()).not.toContain('myaccount')
    expect(everything()).not.toContain('key=abc')
    expect(getObservedStates()[0]).toMatchObject({ component: 'audit', failing: true, lastFailureReason: 'forbidden' })

    // A different cause is a new state change and is reported again.
    recordStorageFailure('audit', Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
    expect(logs.warn).toHaveBeenCalledTimes(2)

    recordStorageSuccess('audit')
    recordStorageSuccess('audit')
    expect(logs.info).toHaveBeenCalledTimes(1)
    const [state] = getObservedStates()
    expect(state.failing).toBe(false)
    expect(state.lastFailureReason).toBe('connect_failed')
    expect(state.lastFailureAt).not.toBeNull()
  })
})
