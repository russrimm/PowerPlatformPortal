import { beforeEach, describe, expect, it, vi } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/logger', () => ({ logger: { warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import { logUpstreamFailure, upstreamErrorCode } from '@/lib/upstreamFailure'

const MARKER = 'UPSTREAM_SECRET tenant 99999999-9999-4999-8999-999999999999 https://internal.example.test/x'

describe('upstreamErrorCode', () => {
  it.each([
    [{ error: { code: 'AuthorizationFailed', message: MARKER } }, 'AuthorizationFailed'],
    [{ errorCode: 'ItemNotFound' }, 'ItemNotFound'],
    [{ code: '0x80040220' }, '0x80040220'],
    [{ error: 'invalid_grant' }, 'invalid_grant'],
  ])('reads the documented code from %j', (body, expected) => {
    expect(upstreamErrorCode(body)).toBe(expected)
  })

  it.each([
    [null],
    ['text'],
    [[{ code: 'x' }]],
    [{ error: { code: 'has spaces and a URL https://internal.example.test' } }],
    [{ error: { message: MARKER } }],
  ])('returns nothing for %j', (body) => {
    expect(upstreamErrorCode(body)).toBeUndefined()
  })
})

describe('logUpstreamFailure', () => {
  beforeEach(() => warn.mockClear())

  it('logs status, code and request id but never the body text', () => {
    const headers = new Headers({ 'x-ms-request-id': '11111111-2222-4333-8444-555555555555' })
    logUpstreamFailure('Test Route', { status: 403, headers }, JSON.stringify({ error: { code: 'Forbidden', message: MARKER } }))

    expect(warn).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(warn.mock.calls[0])
    expect(logged).toContain('Forbidden')
    expect(logged).toContain('11111111-2222-4333-8444-555555555555')
    expect(logged).toContain('403')
    expect(logged).not.toContain('UPSTREAM_SECRET')
    expect(logged).not.toContain('internal.example.test')
    expect(logged).not.toContain('99999999-9999-4999-8999-999999999999')
  })

  it('tolerates a missing, non-JSON, or oversized-code body and an unsafe request id', () => {
    logUpstreamFailure('Test Route', { status: 502, headers: new Headers({ 'request-id': 'not a safe id!' }) }, `<html>${MARKER}</html>`)
    logUpstreamFailure('Test Route', { status: 500 })

    const logged = JSON.stringify(warn.mock.calls)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(logged).not.toContain('UPSTREAM_SECRET')
    expect(logged).not.toContain('not a safe id')
  })
})
