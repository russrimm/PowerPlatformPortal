import { beforeAll, describe, expect, it } from 'vitest'
import { generateKeyPair, SignJWT } from 'jose'
import { entraIssuer, verifyEntraIdentity } from '@/lib/entraIdentity'
import { resolveEntraCredentials } from '@/lib/authConfig'
import { getSessionAuthBinding } from '@/lib/sessionAuthBinding'

const OLD = '11111111-1111-4111-8111-111111111111'
const NEW = '22222222-2222-4222-8222-222222222222'
const CLIENT = '33333333-3333-4333-8333-333333333333'
const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', AZURE_TENANT_ID: OLD, AZURE_CLIENT_ID: CLIENT, AZURE_CLIENT_SECRET: 'unit-test-only-placeholder' }
let pair: Awaited<ReturnType<typeof generateKeyPair>>
beforeAll(async () => { pair = await generateKeyPair('RS256') })

async function fixture(claims: Record<string, unknown> = {}, audience = CLIENT, issuer = entraIssuer(NEW)) {
  return new SignJWT({ tid: NEW, oid: NEW, ...claims }).setProtectedHeader({ alg: 'RS256' })
    .setIssuer(issuer).setAudience(audience).setSubject('unit-account')
    .setIssuedAt().setExpirationTime('5m').sign(pair.privateKey)
}

describe('account-native authority and cryptographically verified identity', () => {
  it('does not use deployment/service tenant aliases as the default sign-in authority', () => {
    expect(resolveEntraCredentials({ ...env, AUTH_AZURE_AD_TENANT_ID: OLD }).tenantId).toBe('organizations')
    expect(resolveEntraCredentials({ ...env, AUTH_SIGNIN_TENANT_ID: NEW }).tenantId).toBe(NEW)
  })

  it('accepts the validated organization regardless of UPN suffix, including guests', async () => {
    const token = await fixture({ preferred_username: 'guest_example.test#EXT#@another.test' })
    const claims = await verifyEntraIdentity(token, CLIENT, 'organizations', async () => pair.publicKey)
    expect(claims.tid).toBe(NEW)
    expect(claims.iss).toBe(entraIssuer(NEW))
  })

  it('rejects issuer/tid disagreement, wrong audience, invalid signatures and explicit authority mismatch', async () => {
    await expect(verifyEntraIdentity(await fixture({}, CLIENT, entraIssuer(OLD)), CLIENT, 'organizations', async () => pair.publicKey)).rejects.toThrow()
    await expect(verifyEntraIdentity(await fixture({}, OLD), CLIENT, 'organizations', async () => pair.publicKey)).rejects.toThrow()
    const wrongKey = await generateKeyPair('RS256')
    await expect(verifyEntraIdentity(await fixture(), CLIENT, 'organizations', async () => wrongKey.publicKey)).rejects.toThrow()
    await expect(verifyEntraIdentity(await fixture(), CLIENT, OLD, async () => pair.publicKey)).rejects.toThrow()
  })

  it('rejects malformed, personal-account and expired identities', async () => {
    for (const tid of ['../../attacker.test', 'organizations', '9188040d-6c67-4c5b-b112-36a304b66dad']) {
      await expect(verifyEntraIdentity(await fixture({ tid }), CLIENT, 'organizations', async () => pair.publicKey)).rejects.toThrow()
    }
    const expired = await new SignJWT({ tid: NEW, oid: NEW }).setProtectedHeader({ alg: 'RS256' })
      .setIssuer(entraIssuer(NEW)).setAudience(CLIENT).setSubject('unit-account')
      .setIssuedAt().setExpirationTime(1).sign(pair.privateKey)
    await expect(verifyEntraIdentity(expired, CLIENT, 'organizations', async () => pair.publicKey)).rejects.toThrow()
  })

  it('retains the configured OAuth client separately from the account tenant', () => {
    expect(getSessionAuthBinding('azure-ad', env)).toMatchObject({ tenantId: 'organizations', clientId: CLIENT })
  })
})
