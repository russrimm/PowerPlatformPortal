import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getStorageHealth: vi.fn(), warn: vi.fn(), info: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { warn: mocks.warn, info: mocks.info, error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/storageHealth/service', () => ({ getStorageHealth: mocks.getStorageHealth }))

import {
  _stopStorageHealthSchedulerForTests,
  parseStorageHealthInterval,
  scheduleStorageHealthChecks,
} from '@/lib/storageHealth/scheduler'

const env = (values: Record<string, string>) => ({ NODE_ENV: 'production', ...values }) as unknown as NodeJS.ProcessEnv

beforeEach(() => {
  vi.useFakeTimers()
  mocks.getStorageHealth.mockReset().mockResolvedValue({})
  mocks.warn.mockClear()
  mocks.info.mockClear()
  _stopStorageHealthSchedulerForTests()
})
afterEach(() => {
  _stopStorageHealthSchedulerForTests()
  vi.useRealTimers()
})

describe('optional periodic storage health check', () => {
  it.each([undefined, '', '0', '  '])('is off by default and when set to %j', value => {
    expect(scheduleStorageHealthChecks(env(value === undefined ? {} : { PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: value }))).toBe(false)
    vi.advanceTimersByTime(24 * 3_600_000)
    expect(mocks.getStorageHealth).not.toHaveBeenCalled()
  })

  it.each(['abc', '-5', '1.5', '1441', '99999999999', '1e3'])('rejects %j with a warning instead of a runaway timer', value => {
    expect(scheduleStorageHealthChecks(env({ PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: value }))).toBe(false)
    expect(mocks.warn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3_600_000)
    expect(mocks.getStorageHealth).not.toHaveBeenCalled()
  })

  it('never runs in local development', () => {
    expect(scheduleStorageHealthChecks(env({ NODE_ENV: 'development', PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: '5' }))).toBe(false)
    vi.advanceTimersByTime(3_600_000)
    expect(mocks.getStorageHealth).not.toHaveBeenCalled()
  })

  it('checks 30 seconds after start and then on the interval, calling the service directly', async () => {
    expect(scheduleStorageHealthChecks(env({ PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: '10' }))).toBe(true)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(mocks.getStorageHealth).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(mocks.getStorageHealth).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(mocks.getStorageHealth).toHaveBeenCalledTimes(2)
    expect(mocks.getStorageHealth).toHaveBeenCalledWith({ refresh: true })
  })

  it('is idempotent across repeated registration', async () => {
    scheduleStorageHealthChecks(env({ PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: '10' }))
    scheduleStorageHealthChecks(env({ PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: '10' }))
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 31_000)
    expect(mocks.getStorageHealth).toHaveBeenCalledTimes(2)
  })

  it('keeps running after a failed check', async () => {
    mocks.getStorageHealth.mockRejectedValueOnce(new Error('redis://:s3cret@host failed'))
    scheduleStorageHealthChecks(env({ PORTAL360_STORAGE_HEALTH_INTERVAL_MIN: '1' }))
    await vi.advanceTimersByTimeAsync(31_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.getStorageHealth.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('s3cret')
  })

  it('parses only whole minutes in range', () => {
    expect(parseStorageHealthInterval('15')).toEqual({ minutes: 15 })
    expect(parseStorageHealthInterval(undefined)).toBeNull()
    expect(parseStorageHealthInterval('0')).toBeNull()
  })
})
