/**
 * Identity evidence helpers for authorization.
 *
 * Authorization never trusts a mutable display attribute on its own. The only
 * immutable identity a verified Entra ID token carries is the pair
 * (`tid`, `oid`). An email or UPN is accepted purely as an operator-friendly
 * lookup key, and only together with the verified tenant it was asserted by:
 * any Entra tenant administrator can set the `mail` attribute of a user in
 * their own tenant to any value, so the same address from a different tenant
 * proves nothing about who the user is.
 *
 * This module is dependency-free so client and server code can share it.
 */

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Printable ASCII only: no whitespace, controls, zero-width or non-ASCII characters.
const SAFE_IDENTIFIER = /^[\x21-\x7e]+$/
const SCOPED_ENTRY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(.+)$/i
const MAX_IDENTIFIER_LENGTH = 320

/** Lowercased GUID, or null for anything that is not a canonical GUID. */
export function normalizeGuid(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return GUID.test(trimmed) ? trimmed.toLowerCase() : null
}

/**
 * Normalize an identifier for an exact-match lookup.
 *
 * Only ASCII case and surrounding ASCII whitespace are ignored. Anything else
 * (inner whitespace, controls, zero-width characters, non-ASCII letters) is
 * rejected rather than folded, because Unicode case mapping can make a
 * different string compare equal to a listed one (for example U+212A KELVIN
 * SIGN lowercases to ASCII "k").
 */
export function normalizeIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '')
  if (!trimmed || trimmed.length > MAX_IDENTIFIER_LENGTH || !SAFE_IDENTIFIER.test(trimmed)) return null
  return trimmed.toLowerCase()
}

/** Normalized address with exactly one "@" and a non-empty local part and domain. */
export function normalizeEmail(value: unknown): string | null {
  const normalized = normalizeIdentifier(value)
  if (!normalized) return null
  const parts = normalized.split('@')
  return parts.length === 2 && parts[0] && parts[1] ? normalized : null
}

/** Domain of an already normalized email. */
export function emailDomain(email: string): string {
  return email.split('@')[1] ?? ''
}

/**
 * The tenant that operates this deployment, from explicit configuration only.
 * Unscoped bootstrap lists (RBAC_*_EMAILS, _DOMAINS, _GROUPS, _OBJECT_IDS) apply
 * to identities issued by this tenant and to no other.
 */
export function getOperatorTenantId(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const candidate of [env.HOME_TENANT_ID, env.AUTH_AZURE_AD_TENANT_ID, env.AZURE_TENANT_ID, env.AUTH_SIGNIN_TENANT_ID]) {
    const tenant = normalizeGuid(candidate)
    if (tenant) return tenant
  }
  return null
}

function parseFlag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1' || (typeof value === 'string' && value.toLowerCase() === 'true')) return true
  if (value === false || value === 0 || value === '0' || (typeof value === 'string' && value.toLowerCase() === 'false')) return false
  return undefined
}

/**
 * Whether the email in a verified token may be used as an authorization lookup
 * key. An explicit `xms_edov` (email domain owner verified) wins. Without it, a
 * guest account (`acct` = 1) is not trusted, because a guest's address is
 * supplied by whoever invited them.
 */
export function isEmailTrusted(claims: Record<string, unknown>): boolean {
  const verified = parseFlag(claims.xms_edov)
  if (verified !== undefined) return verified
  return parseFlag(claims.acct) !== true
}

let warnedUnscoped = false

/**
 * Entries of a comma-separated env list that apply to an identity from
 * `tenantId`. An entry written `<tenant-guid>:<value>` applies only to that
 * tenant. An unscoped entry applies only to the operator tenant, and to nobody
 * when no operator tenant is configured.
 */
export function applicableEntries(
  envValue: string | undefined,
  tenantId: string,
  operatorTenantId: string | null,
  normalize: (value: string) => string | null,
  name = 'RBAC list',
): string[] {
  const out: string[] = []
  for (const raw of (envValue ?? '').split(',')) {
    const entry = raw.trim()
    if (!entry) continue
    const scoped = SCOPED_ENTRY.exec(entry)
    if (scoped) {
      const value = normalize(scoped[2])
      if (value && scoped[1].toLowerCase() === tenantId) out.push(value)
      continue
    }
    if (!operatorTenantId) {
      if (!warnedUnscoped) {
        warnedUnscoped = true
        console.warn(`[rbac] ${name} has unscoped entries that are ignored because no operator tenant is configured. Set HOME_TENANT_ID to your tenant GUID or scope entries as <tenant-guid>:<value>.`)
      }
      continue
    }
    const value = normalize(entry)
    if (value && operatorTenantId === tenantId) out.push(value)
  }
  return out
}
