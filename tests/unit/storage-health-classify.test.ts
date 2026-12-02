import { describe, expect, it } from 'vitest'

import { classifyBackendError, classifyLatency, worstStatus } from '@/lib/storageHealth/classify'
import { STORAGE_REASONS, STORAGE_STATUSES } from '@/lib/storageHealth/types'

const SECRETS = [
  'cache.redis.cache.windows.net',
  's3cret-password',
  '10.20.30.40',
  'myaccount.documents.azure.com',
  '11111111-1111-4111-8111-111111111111',
  'AccountKey=abc123==',
  'Bearer eyJhbGciOi',
]

function named(name: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { name }, extra)
}

const leaky = `${SECRETS.join(' ')} redis://:s3cret-password@cache.redis.cache.windows.net:6380`

describe('storage health classifier', () => {
  it.each([
    [Object.assign(new Error(leaky), { code: 'ECONNREFUSED' }), 'unreachable', 'connect_failed'],
    [Object.assign(new Error(leaky), { code: 'ECONNRESET' }), 'unreachable', 'connect_failed'],
    [Object.assign(new Error(leaky), { code: 'ENOTFOUND' }), 'unreachable', 'dns_failure'],
    [Object.assign(new Error(leaky), { code: 'EAI_AGAIN' }), 'unreachable', 'dns_failure'],
    [Object.assign(new Error(leaky), { code: 'ETIMEDOUT' }), 'unreachable', 'timeout'],
    [named('ConnectionTimeoutError', leaky), 'unreachable', 'timeout'],
    [named('TimeoutError', leaky), 'unreachable', 'timeout'],
    [named('SocketClosedUnexpectedlyError', leaky), 'unreachable', 'connection_lost'],
    [named('ClientClosedError', leaky), 'unreachable', 'connection_lost'],
    [named('ErrorReply', `WRONGPASS invalid username-password pair ${leaky}`), 'unauthorized', 'auth_failed'],
    [named('ErrorReply', `NOAUTH Authentication required. ${leaky}`), 'unauthorized', 'auth_failed'],
    [named('ErrorReply', `NOPERM this user has no permissions to run the 'set' command ${leaky}`), 'unauthorized', 'write_denied'],
    [named('ErrorReply', `READONLY You can't write against a read only replica. ${leaky}`), 'degraded', 'write_denied'],
    [named('CredentialUnavailableError', leaky), 'unauthorized', 'credential_unavailable'],
    [named('AuthenticationError', leaky), 'unauthorized', 'auth_failed'],
    [Object.assign(new Error(leaky), { code: 401 }), 'unauthorized', 'auth_failed'],
    [Object.assign(new Error(leaky), { code: 403 }), 'unauthorized', 'forbidden'],
    [Object.assign(new Error(leaky), { statusCode: 403 }), 'unauthorized', 'forbidden'],
    [Object.assign(new Error(leaky), { code: 404 }), 'misconfigured', 'database_not_found'],
    [Object.assign(new Error(leaky), { code: 429 }), 'degraded', 'throttled'],
    [Object.assign(new Error(leaky), { code: 503 }), 'unreachable', 'service_unavailable'],
    [Object.assign(new Error(leaky), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }), 'unreachable', 'tls_failure'],
    [new Error(leaky), 'degraded', 'unexpected_error'],
    ['plain string failure ' + leaky, 'degraded', 'unexpected_error'],
    [null, 'degraded', 'unexpected_error'],
  ])('maps %# to a closed status and reason without echoing the upstream text', (error, status, reason) => {
    const result = classifyBackendError(error)
    expect(result).toEqual({ status, reason })
    expect(STORAGE_STATUSES).toContain(result.status)
    expect(STORAGE_REASONS).toContain(result.reason)
    const serialized = JSON.stringify(result)
    for (const secret of SECRETS) expect(serialized).not.toContain(secret)
  })

  it('classifies the real node-redis error classes, which do not set an error name', () => {
    // node-redis defines `class ErrorReply extends Error {}` and subclasses without setting `name`,
    // so only the constructor name and the reply text distinguish them.
    class SimpleError extends Error {}
    class ConnectionTimeoutError extends Error { constructor() { super('Connection timeout') } }
    class SocketClosedUnexpectedlyError extends Error { constructor() { super('Socket closed unexpectedly') } }
    class ReconnectStrategyError extends Error {
      constructor(readonly originalError: Error, readonly socketError: Error) { super(originalError.message) }
    }
    const noauth = new SimpleError(`NOAUTH HELLO must be called with the client already authenticated ${leaky}`)
    expect(noauth.name).toBe('Error')
    expect(classifyBackendError(noauth)).toEqual({ status: 'unauthorized', reason: 'auth_failed' })
    expect(classifyBackendError(new SimpleError(`WRONGPASS invalid username-password pair ${leaky}`)))
      .toEqual({ status: 'unauthorized', reason: 'auth_failed' })
    expect(classifyBackendError(new SimpleError(`ERR invalid password ${leaky}`)))
      .toEqual({ status: 'unauthorized', reason: 'auth_failed' })
    expect(classifyBackendError(new ConnectionTimeoutError())).toEqual({ status: 'unreachable', reason: 'timeout' })
    expect(classifyBackendError(new SocketClosedUnexpectedlyError())).toEqual({ status: 'unreachable', reason: 'connection_lost' })

    const refused = Object.assign(new Error(`connect ECONNREFUSED 10.20.30.40:6380 ${leaky}`), { code: 'ECONNREFUSED' })
    const wrapped = classifyBackendError(new ReconnectStrategyError(new Error(leaky), refused))
    expect(wrapped).toEqual({ status: 'unreachable', reason: 'connect_failed' })
    expect(JSON.stringify(wrapped)).not.toContain('10.20.30.40')
  })

  it('still recognizes a Redis reply when a bundler has renamed the error class', () => {
    class a extends Error {}
    expect(classifyBackendError(new a('NOPERM this user has no permissions')))
      .toEqual({ status: 'unauthorized', reason: 'write_denied' })
  })

  it('lets the caller say what a 404 means for the resource it was reading', () => {
    expect(classifyBackendError(Object.assign(new Error('x'), { code: 404 }), { notFound: 'container_not_found' }))
      .toEqual({ status: 'misconfigured', reason: 'container_not_found' })
  })

  it('maps local file errors without reporting paths', () => {
    const denied = Object.assign(new Error("EACCES: permission denied, open 'C:\\secret\\App_Data\\x.json'"), { code: 'EACCES' })
    expect(classifyBackendError(denied, { target: 'file' })).toEqual({ status: 'unauthorized', reason: 'directory_not_writable' })
    const readOnly = Object.assign(new Error('EROFS'), { code: 'EROFS' })
    expect(classifyBackendError(readOnly, { target: 'file' })).toEqual({ status: 'unauthorized', reason: 'directory_not_writable' })
  })

  it('treats a slow but working backend as degraded, not healthy', () => {
    expect(classifyLatency(12)).toBe('ok')
    expect(classifyLatency(1_999)).toBe('ok')
    expect(classifyLatency(2_000)).toBe('degraded')
    expect(classifyLatency(9_000)).toBe('degraded')
  })

  it('ranks the most operator-relevant failure first', () => {
    expect(worstStatus(['ok', 'degraded'])).toBe('degraded')
    expect(worstStatus(['ok', 'unauthorized', 'degraded'])).toBe('unauthorized')
    expect(worstStatus(['misconfigured', 'unreachable'])).toBe('unreachable')
    expect(worstStatus(['ok'])).toBe('ok')
    expect(worstStatus([])).toBe('ok')
  })
})
