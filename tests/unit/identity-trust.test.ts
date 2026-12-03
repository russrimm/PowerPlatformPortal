import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveRoleFromClaims, resolveRoleForEmail } from '@/lib/rbac'
import { getOperatorTenantId, isEmailTrusted, normalizeEmail, normalizeIdentifier } from '@/lib/identity'

const HOME = '11111111-1111-4111-8111-111111111111'
const FOREIGN = '22222222-2222-4222-8222-222222222222'
const OID = '33333333-3333-4333-8333-333333333333'
const OTHER_OID = '44444444-4444-4444-8444-444444444444'
const ADMIN_GROUP = '55555555-5555-4555-8555-555555555555'
const ADMIN = 'admin@home.example'

function configure(overrides: Record<string, string> = {}) {
  const env: Record<string, string> = {
    HOME_TENANT_ID: HOME, AUTH_AZURE_AD_TENANT_ID: '', AZURE_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: '',
    RBAC_DEFAULT_ROLE: 'viewer',
    RBAC_ADMIN_EMAILS: ADMIN, RBAC_OPERATOR_EMAILS: 'ops@home.example', RBAC_VIEWER_EMAILS: '',
    RBAC_ADMIN_DOMAINS: 'admins.example', RBAC_OPERATOR_DOMAINS: '', RBAC_VIEWER_DOMAINS: '',
    RBAC_ADMIN_GROUPS: ADMIN_GROUP, RBAC_OPERATOR_GROUPS: '', RBAC_VIEWER_GROUPS: '',
    RBAC_ADMIN_OBJECT_IDS: '', RBAC_OPERATOR_OBJECT_IDS: '', RBAC_VIEWER_OBJECT_IDS: '',
    ...overrides,
  }
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
}

describe('role claims are bound to the verified tenant, not to a mutable email', () => {
  beforeEach(() => configure())
  afterEach(() => vi.unstubAllEnvs())

  it('grants the bootstrap admin list only to identities from the home tenant', () => {
    expect(resolveRoleFromClaims({ email: ADMIN, tenantId: HOME, objectId: OID })).toBe('admin')
    expect(resolveRoleFromClaims({ email: 'ops@home.example', tenantId: HOME, objectId: OID })).toBe('operator')
  })

  it('ignores a victim admin email asserted by a token from another tenant (nOAuth)', () => {
    expect(resolveRoleFromClaims({ email: ADMIN, tenantId: FOREIGN, objectId: OID })).toBe('viewer')
    expect(resolveRoleFromClaims({ email: 'someone@admins.example', tenantId: FOREIGN, objectId: OID })).toBe('viewer')
  })

  it('does not apply group object IDs from a foreign tenant to the home bootstrap list', () => {
    expect(resolveRoleFromClaims({ tenantId: FOREIGN, objectId: OID, groups: [ADMIN_GROUP] })).toBe('viewer')
    expect(resolveRoleFromClaims({ tenantId: HOME, objectId: OID, groups: [ADMIN_GROUP] })).toBe('admin')
  })

  it('fails closed when the verified tenant is missing or malformed', () => {
    expect(resolveRoleFromClaims({ email: ADMIN })).toBe('viewer')
    expect(resolveRoleFromClaims({ email: ADMIN, tenantId: 'not-a-guid', objectId: OID })).toBe('viewer')
    expect(resolveRoleForEmail(ADMIN)).toBe('viewer')
  })

  it('honors operator lists scoped to a specific tenant and nothing else', () => {
    configure({ RBAC_ADMIN_EMAILS: `${FOREIGN}:partner@other.example` })
    expect(resolveRoleFromClaims({ email: 'partner@other.example', tenantId: FOREIGN, objectId: OID })).toBe('admin')
    expect(resolveRoleFromClaims({ email: 'partner@other.example', tenantId: HOME, objectId: OID })).toBe('viewer')
    expect(resolveRoleFromClaims({ email: 'partner@other.example', tenantId: '66666666-6666-4666-8666-666666666666', objectId: OID })).toBe('viewer')
  })

  it('does not apply unscoped lists when no operator tenant is configured', () => {
    configure({ HOME_TENANT_ID: '' })
    expect(resolveRoleFromClaims({ email: ADMIN, tenantId: HOME, objectId: OID })).toBe('viewer')
    configure({ HOME_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: HOME })
    expect(resolveRoleFromClaims({ email: ADMIN, tenantId: HOME, objectId: OID })).toBe('admin')
  })

  it('binds object-ID lists to the tenant and the immutable oid', () => {
    configure({ RBAC_ADMIN_OBJECT_IDS: `${OID},${FOREIGN}:${OTHER_OID}` })
    expect(resolveRoleFromClaims({ tenantId: HOME, objectId: OID })).toBe('admin')
    expect(resolveRoleFromClaims({ tenantId: FOREIGN, objectId: OID })).toBe('viewer')
    expect(resolveRoleFromClaims({ tenantId: FOREIGN, objectId: OTHER_OID })).toBe('admin')
    expect(resolveRoleFromClaims({ tenantId: HOME, objectId: OTHER_OID })).toBe('viewer')
  })

  it('does not trust an email whose domain owner is reported unverified, or a guest without proof', () => {
    expect(resolveRoleFromClaims({ email: ADMIN, tenantId: HOME, objectId: OID, emailTrusted: false })).toBe('viewer')
    expect(isEmailTrusted({ xms_edov: false })).toBe(false)
    expect(isEmailTrusted({ xms_edov: '0' })).toBe(false)
    expect(isEmailTrusted({ acct: 1 })).toBe(false)
    expect(isEmailTrusted({ acct: 1, xms_edov: true })).toBe(true)
    expect(isEmailTrusted({ acct: 0 })).toBe(true)
    expect(isEmailTrusted({})).toBe(true)
  })

  it('still honors tenant-issued app roles and directory roles inside the issuing tenant', () => {
    expect(resolveRoleFromClaims({ tenantId: FOREIGN, objectId: OID, appRoles: ['PortalOperator'] })).toBe('operator')
    expect(resolveRoleFromClaims({ tenantId: FOREIGN, objectId: OID, directoryRoles: ['62e90394-69f5-4237-9190-012177145e10'] })).toBe('admin')
  })

  it.each([
    ['Kelvin sign case-folds onto ASCII k', '\u212Aate@home.example'],
    ['full-width letters', 'ａdmin@home.example'],
    ['dotted capital I', 'admİn@home.example'],
    ['trailing zero-width space', `${ADMIN}\u200b`],
    ['embedded NUL', 'admin\u0000@home.example'],
    ['second @ smuggling the domain', 'x@admins.example@evil.example'],
    ['inner whitespace', 'adm in@home.example'],
    ['non-breaking space padding', `\u00a0${ADMIN}`],
  ])('rejects lookalike identifier: %s', (_name, spoofed) => {
    configure({ RBAC_ADMIN_EMAILS: `${ADMIN},kate@home.example`, RBAC_ADMIN_DOMAINS: 'admins.example' })
    expect(resolveRoleFromClaims({ email: spoofed, tenantId: HOME, objectId: OID })).toBe('viewer')
  })

  it('normalizes only harmless differences: case and surrounding ASCII whitespace', () => {
    expect(normalizeIdentifier('  Admin@Home.Example \n')).toBe(ADMIN)
    expect(normalizeEmail('Admin@Home.Example')).toBe(ADMIN)
    expect(normalizeEmail('a@b@c')).toBeNull()
    expect(normalizeEmail('@home.example')).toBeNull()
    expect(normalizeEmail('admin@')).toBeNull()
    expect(normalizeEmail('')).toBeNull()
    expect(normalizeEmail(undefined)).toBeNull()
    expect(resolveRoleFromClaims({ email: '  ADMIN@HOME.EXAMPLE ', tenantId: HOME, objectId: OID })).toBe('admin')
  })

  it('resolves the operator tenant from explicit configuration only', () => {
    expect(getOperatorTenantId()).toBe(HOME)
    configure({ HOME_TENANT_ID: '', AZURE_TENANT_ID: FOREIGN })
    expect(getOperatorTenantId()).toBe(FOREIGN)
    configure({ HOME_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: 'organizations' })
    expect(getOperatorTenantId()).toBeNull()
    configure({ HOME_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: HOME.toUpperCase() })
    expect(getOperatorTenantId()).toBe(HOME)
  })
})
