import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'
const keys = createRemoteJWKSet(new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys'))

export function isOrganizationTenant(value: unknown): value is string {
  return typeof value === 'string' && GUID.test(value) && value.toLowerCase() !== PERSONAL_TENANT
}

export function entraIssuer(tenantId: string): string {
  if (!isOrganizationTenant(tenantId)) throw new Error('Invalid organization tenant')
  return `https://login.microsoftonline.com/${tenantId.toLowerCase()}/v2.0`
}

/** Unverified tid only selects a constrained expected issuer; it never grants access. */
export async function verifyEntraIdentity(
  idToken: string,
  clientId: string,
  authority: string,
  key: JWTVerifyGetKey = keys,
) {
  const candidate = decodeJwt(idToken).tid
  if (!isOrganizationTenant(candidate)) throw new Error('A work or school organization is required')
  if (authority !== 'organizations' && authority.toLowerCase() !== candidate.toLowerCase()) {
    throw new Error('Sign-in tenant does not match the configured authority')
  }
  const { payload } = await jwtVerify(idToken, key, {
    algorithms: ['RS256'],
    audience: clientId,
    issuer: entraIssuer(candidate),
    requiredClaims: ['exp', 'iat', 'sub', 'tid', 'oid'],
  })
  if (payload.tid !== candidate || typeof payload.oid !== 'string' || !GUID.test(payload.oid)
    || typeof payload.sub !== 'string' || !payload.sub) throw new Error('Invalid Entra account identity')
  return payload
}
