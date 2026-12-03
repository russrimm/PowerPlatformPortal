import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  ACCESS_CAUSES,
  ACCESS_GUIDE_ANCHORS,
  NAVIGATION_ROLE_NAMES,
  accessStateForCause,
  guideUrl,
  resolveAccessState,
  type AccessCause,
} from '@/lib/accessState'
import { ENTRA_ROLE_TO_NAV_SCOPES } from '@/lib/navPermissions'
import { getRolesWithPermission, isPortalPermission } from '@/lib/rbac'

const options = { subject: 'admin activity' }

const SENSITIVE = [
  '8f1c2d3e-4b5a-6789-abcd-ef0123456789',
  'alex.viewer@contoso.example',
  'contoso-prod.crm.dynamics.com',
  'eyJhbGciOiJSUzI1NiJ9.payload.signature',
  'AADSTS50076',
  'Trace ID: 00000000-0000-0000-0000-000000000000',
  'D:\\repos\\secret\\App_Data',
]

describe('resolveAccessState: authoritative server signals', () => {
  it('names the portal permission and roles from the server RBAC decision', () => {
    const state = resolveAccessState(
      { status: 403, body: { error: 'Forbidden', code: 'portal_permission_required', requiredPermission: 'audit.view' } },
      options,
    )
    expect(state).toMatchObject({ cause: 'portal_permission', fixer: 'portal_admin', action: { kind: 'copy-request' } })
    expect(state?.requirement).toContain('audit.view')
    expect(state?.requirement).toContain('Portal Operator')
    expect(state?.requirement).toContain('Portal Admin')
    expect(state?.requirement).not.toContain('Portal Viewer')
    expect(state?.action.text).toContain('audit.view')
    expect(state?.action.text).toContain('admin activity')
  })

  it('accepts a 403 that only carries the permission field, but never guesses from a bare 403', () => {
    expect(resolveAccessState({ status: 403, body: { requiredPermission: 'rbac.manage' } }, options)?.cause).toBe('portal_permission')
    expect(resolveAccessState({ status: 403, body: { error: 'Forbidden' } }, options)).toBeNull()
    expect(resolveAccessState({ status: 403, body: { error: 'You do not have access to this tenant.' } }, options)).toBeNull()
    expect(resolveAccessState({ status: 403 }, options)).toBeNull()
  })

  it('ignores a permission name the portal does not define', () => {
    expect(resolveAccessState({ status: 403, body: { requiredPermission: 'tenant.secrets.read' } }, options)).toBeNull()
    expect(resolveAccessState({ status: 403, body: { requiredPermission: { toString: 'x' } } }, options)).toBeNull()
  })

  it('maps a consent gap to the Entra admin with the resource and scope named', () => {
    const state = resolveAccessState(
      {
        status: 401,
        body: {
          error: 'reauth_required', reason: 'consent_required', consentRequired: true,
          requiredScopes: ['https://service.powerapps.com/.default'],
        },
      },
      { subject: 'the environment list' },
    )
    expect(state).toMatchObject({ cause: 'consent_required', fixer: 'entra_admin', action: { kind: 'copy-request' } })
    expect(state?.requirement).toBe('PowerApps Service (user_impersonation)')
    expect(state?.summary).toMatch(/administrator/i)
    expect(state?.action.text).toContain('PowerApps Service (user_impersonation)')
    expect(state?.action.text).toMatch(/consent/i)
  })

  it('still reports consent when the route sent no scope', () => {
    const state = resolveAccessState({ status: 401, body: { consentRequired: true } }, options)
    expect(state?.cause).toBe('consent_required')
    expect(state?.requirement).toBeUndefined()
    expect(state?.action.text).toContain('admin activity')
  })

  it('maps interaction and MFA to a sign-in the user can complete, never to session expiry', () => {
    const state = resolveAccessState({ status: 401, body: { error: 'reauth_required', interactionRequired: true } }, options)
    expect(state).toMatchObject({ cause: 'interaction_required', fixer: 'you', action: { kind: 'sign-in', label: 'Sign in again' } })
    expect(resolveAccessState({ status: 401, body: { error: 'reauth_required', reason: 'obo_failed' } }, options)?.cause)
      .toBe('interaction_required')
  })

  it('maps a stale or missing session to the shared sign-in', () => {
    for (const body of [{}, { requiresAuth: true }, { error: 'reauth_required' }, { error: 'reauth_required', reason: 'token_expired' }, { reason: 'invalid_grant' }]) {
      expect(resolveAccessState({ status: 401, body }, options)).toMatchObject({
        cause: 'session_expired', fixer: 'you', action: { kind: 'sign-in', label: 'Sign in again' },
      })
    }
    expect(resolveAccessState({ status: 200, body: { requiresAuth: true } }, options)?.cause).toBe('session_expired')
  })

  it('keeps consent and interaction ahead of a generic 401', () => {
    expect(resolveAccessState({ status: 401, body: { consentRequired: true, interactionRequired: true } }, options)?.cause)
      .toBe('consent_required')
  })

  it('leaves separate identities and ordinary failures to the caller', () => {
    expect(resolveAccessState({ status: 401, body: { requiresDeviceAuth: true } }, options)).toBeNull()
    expect(resolveAccessState({ status: 401, body: { requiresDevOpsAuth: true } }, options)).toBeNull()
    expect(resolveAccessState({ status: 500, body: { error: 'Failed to load' } }, options)).toBeNull()
    expect(resolveAccessState({ status: 400, body: { error: 'Invalid request' } }, options)).toBeNull()
    expect(resolveAccessState({ status: 200, body: null }, options)).toBeNull()
    expect(resolveAccessState({}, options)).toBeNull()
  })

  it('maps the upstream inventory outcomes and the storage codes', () => {
    expect(resolveAccessState({ status: 403, body: { code: 'inventory_forbidden', requiresAdminRole: true } }, options))
      .toMatchObject({ cause: 'service_denied', fixer: 'entra_admin', action: { kind: 'copy-request' } })
    expect(resolveAccessState({ status: 502, body: { code: 'inventory_unavailable' } }, options))
      .toMatchObject({ cause: 'service_unavailable', fixer: 'you' })
    expect(resolveAccessState({ status: 503, body: { code: 'storage_unavailable' } }, options))
      .toMatchObject({ cause: 'storage_unavailable', fixer: 'operator' })
    expect(resolveAccessState({ status: 503, body: { code: 'audit_storage_unavailable' } }, options))
      .toMatchObject({ cause: 'not_configured', fixer: 'operator' })
    expect(resolveAccessState({ status: 503, body: { notConfigured: true } }, options)?.cause).toBe('not_configured')
  })

  it('names a missing Dataverse security role from the route code, who assigns it, and never guesses it from a bare 403', () => {
    const state = resolveAccessState(
      { status: 403, body: { code: 'dataverse_role_required', requiredRole: 'Bot Transcript Viewer' } },
      { subject: 'conversation transcripts', canRetry: true },
    )!
    expect(state).toMatchObject({ cause: 'dataverse_role', fixer: 'environment_admin', action: { kind: 'copy-request' } })
    expect(state.requirement).toBe('Bot Transcript Viewer security role in this environment')
    expect(state.summary).toContain('conversation transcripts')
    expect(state.summary).toContain('the Bot Transcript Viewer security role')
    expect(state.action.text).toContain('Bot Transcript Viewer')
    expect(resolveAccessState({ status: 403, body: { error: 'Forbidden' } }, options)).toBeNull()
  })

  it('drops a Dataverse role the portal does not list, so server text cannot reach the page', () => {
    const state = resolveAccessState(
      { status: 403, body: { code: 'dataverse_role_required', requiredRole: 'alex.viewer@contoso.example' } },
      options,
    )!
    expect(state.cause).toBe('dataverse_role')
    expect(state.requirement).toBeUndefined()
    expect(JSON.stringify(state)).not.toContain('contoso.example')
  })

  it('maps the Dataverse outage code to a retryable service state', () => {
    expect(resolveAccessState({ status: 502, body: { code: 'dataverse_unavailable' } }, { ...options, canRetry: true }))
      .toMatchObject({ cause: 'service_unavailable', action: { kind: 'retry' } })
  })

  it('offers a retry for transient causes only when the page can retry, and the guide otherwise', () => {
    const body = { code: 'storage_unavailable' }
    expect(resolveAccessState({ status: 503, body }, { ...options, canRetry: true })?.action).toMatchObject({ kind: 'retry', label: 'Try again' })
    expect(resolveAccessState({ status: 503, body }, options)?.action.kind).toBe('guide')
  })

  it('shows the closed storage reason wording only when the server sent one', () => {
    const plain = resolveAccessState({ status: 503, body: { code: 'storage_unavailable' } }, options)
    const admin = resolveAccessState({ status: 503, body: { code: 'storage_unavailable', storageReason: 'forbidden' } }, options)
    expect(plain?.detail).toBeUndefined()
    expect(admin?.detail).toContain('data-plane role')
    const unknown = resolveAccessState({ status: 503, body: { code: 'storage_unavailable', storageReason: 'Key=abc;Endpoint=https://x' } }, options)
    expect(unknown?.detail).toBeUndefined()
  })
})

describe('accessStateForCause: server-side tile and signal causes', () => {
  it('builds every cause with a title, owner, one action, and a guide link', () => {
    for (const cause of ACCESS_CAUSES) {
      const state = accessStateForCause({ cause }, options)
      expect(state.cause).toBe(cause)
      expect(state.title.length).toBeGreaterThan(5)
      expect(state.summary.length).toBeGreaterThan(20)
      expect(state.compactTitle.length).toBeGreaterThan(3)
      expect(state.compactNote.length).toBeGreaterThan(10)
      expect(state.fixerLabel.length).toBeGreaterThan(2)
      expect(state.guide.href).toBe(guideUrl(cause))
      expect(state.guide.href).toContain(`#${ACCESS_GUIDE_ANCHORS[cause]}`)
      expect(['sign-in', 'copy-request', 'retry', 'guide', 'none']).toContain(state.action.kind)
    }
  })

  it('assigns the right owner and primary action to each cause', () => {
    const expected: Record<AccessCause, [string, string]> = {
      portal_permission: ['portal_admin', 'copy-request'],
      consent_required: ['entra_admin', 'copy-request'],
      interaction_required: ['you', 'sign-in'],
      session_expired: ['you', 'sign-in'],
      service_denied: ['entra_admin', 'copy-request'],
      dataverse_role: ['environment_admin', 'copy-request'],
      service_unavailable: ['you', 'guide'],
      storage_unavailable: ['operator', 'guide'],
      not_configured: ['operator', 'guide'],
      no_data: ['you', 'none'],
    }
    for (const cause of ACCESS_CAUSES) {
      const state = accessStateForCause({ cause }, options)
      expect([state.fixer, state.action.kind], cause).toEqual(expected[cause])
    }
  })

  it('names the navigation roles when the Power Platform area is not granted', () => {
    const state = accessStateForCause({ cause: 'portal_permission', navigation: true }, { subject: 'Power Platform' })
    expect(state.fixer).toBe('entra_admin')
    expect(state.requirement).toContain('Global Administrator')
    expect(state.requirement).toContain('Power Platform Administrator')
    expect(state.action.text).toContain('Power Platform')
  })

  it('keeps the navigation role names in step with the roles the server honors', () => {
    expect(Object.keys(NAVIGATION_ROLE_NAMES).sort()).toEqual(Object.keys(ENTRA_ROLE_TO_NAV_SCOPES).sort())
  })

  it('degrades a missing or unknown cause to a neutral unavailable state instead of throwing', () => {
    const state = accessStateForCause({ cause: 'not-a-cause' as AccessCause }, options)
    expect(state.cause).toBe('service_unavailable')
  })

  it('works without a subject', () => {
    const state = accessStateForCause({ cause: 'consent_required' }, { subject: '' })
    expect(state.summary).not.toMatch(/undefined|null|\s{2,}/)
    expect(state.action.text).not.toMatch(/undefined|null/)
  })
})

describe('scope and permission handling', () => {
  it('lists only vetted resources and scope names, and drops anything that could carry a host or token', () => {
    const state = resolveAccessState({
      status: 401,
      body: {
        consentRequired: true,
        requiredScopes: [
          'https://contoso-prod.crm.dynamics.com/.default',
          'https://api.powerplatform.com/.default',
          'ResourceQuery.Resources.Read',
          'https://evil.example/exfil?token=eyJhbGciOiJSUzI1NiJ9.payload.signature',
          'Bearer eyJhbGciOiJSUzI1NiJ9.payload.signature',
          { nested: true },
          42,
        ],
      },
    }, options)
    expect(state?.requirement).toContain('Dataverse (user_impersonation)')
    expect(state?.requirement).toContain('Power Platform API')
    expect(state?.requirement).toContain('ResourceQuery.Resources.Read')
    const text = JSON.stringify(state)
    for (const value of ['contoso-prod', 'evil.example', 'eyJhbGci', 'Bearer', 'nested']) expect(text).not.toContain(value)
  })

  it('caps how many scopes are listed', () => {
    const scopes = Array.from({ length: 40 }, (_, index) => `Resource.Scope${index}.Read`)
    const state = resolveAccessState({ status: 401, body: { consentRequired: true, requiredScopes: scopes } }, options)
    expect((state?.requirement ?? '').split(',').length).toBeLessThanOrEqual(6)
  })

  it('derives the roles for each permission from the real RBAC definition', () => {
    expect(getRolesWithPermission('portal.read')).toEqual(['viewer', 'operator', 'admin'])
    expect(getRolesWithPermission('audit.view')).toEqual(['operator', 'admin'])
    expect(getRolesWithPermission('rbac.manage')).toEqual(['admin'])
    expect(isPortalPermission('audit.view')).toBe(true)
    expect(isPortalPermission('audit')).toBe(false)
  })
})

describe('no leakage', () => {
  it('never echoes server free text, identifiers, hosts, tokens or paths', () => {
    const hostile = {
      error: SENSITIVE[3],
      message: `Insufficient permissions in tenant ${SENSITIVE[0]} for ${SENSITIVE[1]}`,
      details: `${SENSITIVE[4]} ${SENSITIVE[5]} ${SENSITIVE[2]}`,
      stack: SENSITIVE[6],
      tenantId: SENSITIVE[0],
      upn: SENSITIVE[1],
      users: [SENSITIVE[1]],
      requiredPermission: 'audit.view',
      storageReason: SENSITIVE[6],
    }
    const cases = [
      { status: 403, body: hostile },
      { status: 401, body: { ...hostile, consentRequired: true } },
      { status: 401, body: { ...hostile, interactionRequired: true } },
      { status: 401, body: { ...hostile, error: 'reauth_required' } },
      { status: 403, body: { ...hostile, code: 'inventory_forbidden' } },
      { status: 403, body: { ...hostile, code: 'dataverse_role_required', requiredRole: SENSITIVE[1] } },
      { status: 502, body: { ...hostile, code: 'dataverse_unavailable' } },
      { status: 502, body: { ...hostile, code: 'inventory_unavailable' } },
      { status: 503, body: { ...hostile, code: 'storage_unavailable' } },
      { status: 503, body: { ...hostile, code: 'audit_storage_unavailable' } },
    ]
    for (const failure of cases) {
      const state = resolveAccessState(failure, { subject: 'admin activity', canRetry: true })
      expect(state, JSON.stringify(failure.body)).not.toBeNull()
      const text = JSON.stringify(state)
      for (const value of SENSITIVE) expect(text, value).not.toContain(value)
    }
  })

  it('tells a viewer nothing beyond static permission, scope and role names', () => {
    const state = resolveAccessState(
      { status: 403, body: { code: 'portal_permission_required', requiredPermission: 'rbac.manage', message: 'Insufficient permissions in tenant 8f1c2d3e-4b5a-6789-abcd-ef0123456789' } },
      { subject: 'the tenant registry' },
    )
    expect(JSON.stringify(state)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
    expect(state?.requirement).toBe('rbac.manage: Portal Admin')
  })
})

describe('guide deep links', () => {
  const guide = readFileSync(path.resolve(import.meta.dirname, '..', '..', 'docs', 'power-platform-api-permissions.md'), 'utf8')
  const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-')
  const anchors = new Set([...guide.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match => slug(match[1])))

  it('points every cause at a section that exists in the permissions guide', () => {
    for (const cause of ACCESS_CAUSES) {
      expect(anchors.has(ACCESS_GUIDE_ANCHORS[cause]), `${cause} -> #${ACCESS_GUIDE_ANCHORS[cause]}`).toBe(true)
    }
  })

  it('uses one stable guide URL', () => {
    expect(guideUrl('consent_required')).toMatch(/^https:\/\/github\.com\/russrimm\/PowerPlatformPortal\/blob\/main\/docs\/power-platform-api-permissions\.md#[a-z0-9-]+$/)
  })
})
