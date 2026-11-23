import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { ManagedAppScope, ManagedAppSource } from './contracts'

export function sourceRevision(source: ManagedAppSource): string {
  return createHash('sha256').update(JSON.stringify([
    source.displayName, source.description, source.appTsx, source.css,
  ])).digest('hex')
}

export function signWorkerRequest(
  secret: string, method: string, path: string, timestamp: string,
  scope: ManagedAppScope, body: string,
): string {
  return createHmac('sha256', secret).update([
    'portal360-managed-apps-v1', method, path, timestamp,
    scope.tenantId, scope.userId, scope.environmentId,
    createHash('sha256').update(body).digest('hex'),
  ].join('\n')).digest('hex')
}

export function verifyWorkerSignature(
  secret: string, method: string, path: string, timestamp: string,
  scope: ManagedAppScope, body: string, signature: string, now = Date.now(),
): boolean {
  if (!/^\d{13}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 60_000
    || !/^[a-f0-9]{64}$/.test(signature)) return false
  const expected = signWorkerRequest(secret, method, path, timestamp, scope, body)
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))
}

export function workerHeaders(
  secret: string, method: string, path: string, scope: ManagedAppScope, body: string,
): Record<string, string> {
  const timestamp = String(Date.now())
  return {
    'Content-Type': 'application/json',
    'x-portal-timestamp': timestamp,
    'x-portal-tenant': scope.tenantId,
    'x-portal-user': scope.userId,
    'x-portal-environment': scope.environmentId,
    'x-portal-signature': signWorkerRequest(secret, method, path, timestamp, scope, body),
  }
}
