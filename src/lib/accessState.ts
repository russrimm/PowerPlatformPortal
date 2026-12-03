import {
  PORTAL_ROLE_LABELS,
  getRolesWithPermission,
  isPortalPermission,
  type Permission,
} from '@/lib/rbac'
import { REASON_TEXT } from '@/lib/storageHealth/reasons'
import { STORAGE_REASONS, type StorageReason } from '@/lib/storageHealth/types'

/**
 * Turns the server's authoritative signals about why something cannot be shown
 * into one plain-language state: what is wrong, who can fix it, and the one
 * thing to do next.
 *
 * The UI only explains. The server stays the authority, so every cause here is
 * read from a status, flag, code or field the server sent. A bare 403 is never
 * guessed to be a missing portal role, because a 403 can also be a tenant
 * check, a CSRF failure or a Microsoft service denial.
 *
 * Output is built only from fixed text plus four vetted inputs: a permission
 * name the portal defines, a Dataverse role name from a fixed list, a resource
 * and scope name from a fixed list, and a storage reason code from the closed
 * storage-health vocabulary. Server `error`,
 * `message` and `details` text, tenant IDs, user names, hosts, tokens and paths
 * are never copied, so the result is safe to show to a user who lacks access.
 */

export const ACCESS_CAUSES = [
  'portal_permission',
  'consent_required',
  'interaction_required',
  'session_expired',
  'service_denied',
  'dataverse_role',
  'service_unavailable',
  'storage_unavailable',
  'not_configured',
  'no_data',
] as const
export type AccessCause = (typeof ACCESS_CAUSES)[number]

export type AccessFixer = 'you' | 'portal_admin' | 'entra_admin' | 'environment_admin' | 'operator'
export type AccessActionKind = 'sign-in' | 'copy-request' | 'retry' | 'guide' | 'none'
export type AccessTone = 'warning' | 'info' | 'danger'

export interface AccessAction {
  kind: AccessActionKind
  label: string
  /** Prepared request text for `copy-request`. Client-side only; nothing is sent anywhere. */
  text?: string
}

export interface AccessState {
  cause: AccessCause
  tone: AccessTone
  title: string
  summary: string
  fixer: AccessFixer
  fixerLabel: string
  /** The exact permission, role or scope that is needed, when the server named one. */
  requirement?: string
  /** One closed-vocabulary sentence for storage problems, only when the server sent a reason. */
  detail?: string
  action: AccessAction
  guide: { label: string; href: string }
  compactTitle: string
  compactNote: string
}

export interface AccessOptions {
  /** Plain noun for what could not be shown, for example "admin activity". */
  subject: string
  /** The page can run the failed request again. */
  canRetry?: boolean
}

export interface AccessCauseInput {
  cause: AccessCause
  requiredPermission?: string
  /** A Dataverse security role the server named. Only names in `DATAVERSE_ROLE_NAMES` are shown. */
  requiredRole?: string
  requiredScopes?: unknown
  storageReason?: string
  /** Set for the Power Platform navigation gate, which is granted by Entra roles, not a portal permission. */
  navigation?: boolean
}

export interface AccessFailure {
  status?: number
  /** Parsed JSON body, or an error thrown by the shared fetcher, which carries the same flags. */
  body?: unknown
}

const GUIDE_FILE =
  'https://github.com/russrimm/PowerPlatformPortal/blob/main/docs/power-platform-api-permissions.md'

/** Headings in docs/power-platform-api-permissions.md. A test fails if one goes missing. */
export const ACCESS_GUIDE_ANCHORS: Record<AccessCause, string> = {
  portal_permission: 'your-portal-role-does-not-include-it',
  consent_required: 'admin-consent-is-missing',
  interaction_required: 'an-extra-sign-in-step-is-required',
  session_expired: 'your-sign-in-expired',
  service_denied: 'microsoft-denied-access',
  dataverse_role: 'your-dataverse-security-role-does-not-include-it',
  service_unavailable: 'a-microsoft-service-did-not-respond',
  storage_unavailable: 'portal-storage-is-unavailable',
  not_configured: 'a-feature-is-not-set-up',
  no_data: 'there-is-no-data-yet',
}

export function guideUrl(cause: AccessCause): string {
  return `${GUIDE_FILE}#${ACCESS_GUIDE_ANCHORS[cause]}`
}

/** Entra roles that grant the Power Platform area. Keys must match `ENTRA_ROLE_TO_NAV_SCOPES`. */
export const NAVIGATION_ROLE_NAMES: Record<string, string> = {
  '62e90394-69f5-4237-9190-012177145e10': 'Global Administrator',
  'f2ef992c-3afb-46b9-b7cf-a126ee74c451': 'Global Reader',
  '11648597-926c-4cf3-9c36-bcebb0ba8dcc': 'Power Platform Administrator',
  '44367163-eba1-44c3-98af-f5787879f96a': 'Dynamics 365 Administrator',
}

const FIXER_LABELS: Record<AccessFixer, string> = {
  you: 'You',
  portal_admin: 'Your portal administrator',
  entra_admin: 'Your Entra administrator',
  environment_admin: 'An administrator of this environment',
  operator: 'Your portal operator',
}

/**
 * Dataverse security roles a route may name. A role outside this list is dropped,
 * so server text can never reach the page through the role field.
 */
export const DATAVERSE_ROLE_NAMES = ['Bot Transcript Viewer'] as const

interface KnownResource {
  resource: string
  scopes: string[]
}

const KNOWN_AUDIENCES: Record<string, KnownResource> = {
  'https://service.powerapps.com/.default': { resource: 'PowerApps Service', scopes: ['user_impersonation'] },
  'https://api.powerplatform.com/.default': { resource: 'Power Platform API', scopes: [] },
  'https://graph.microsoft.com/.default': { resource: 'Microsoft Graph', scopes: [] },
  'https://service.flow.microsoft.com/.default': { resource: 'Microsoft Flow Service', scopes: ['Flows.Read.All'] },
  'https://service.flow.microsoft.com//.default': { resource: 'Microsoft Flow Service', scopes: ['Flows.Read.All'] },
  'https://management.azure.com/.default': { resource: 'Azure Service Management', scopes: ['user_impersonation'] },
  'https://api.loganalytics.io/.default': { resource: 'Azure Monitor Logs', scopes: [] },
  'https://purview.azure.net/.default': { resource: 'Microsoft Purview', scopes: ['Purview.DelegatedAccess'] },
  '96ff4394-9197-43aa-b393-6a41652e21f8/.default': { resource: 'Power Virtual Agents (Copilot Studio)', scopes: ['user_impersonation'] },
  'https://cognitiveservices.azure.com/.default': { resource: 'Azure AI inference', scopes: [] },
}

// An organization's Dataverse host names the tenant, so only the product is shown.
const DATAVERSE_AUDIENCE = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.dynamics\.(?:com|us|cn)\/\.default$/i
const SCOPE_NAME = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){1,4}$/
const MAX_LISTED_SCOPES = 5

function asFields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function describeRequiredScopes(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  const listed: string[] = []
  const add = (entry: string) => {
    if (!listed.includes(entry) && listed.length < MAX_LISTED_SCOPES) listed.push(entry)
  }
  for (const scope of value) {
    if (typeof scope !== 'string') continue
    const known = KNOWN_AUDIENCES[scope] ?? (DATAVERSE_AUDIENCE.test(scope) ? { resource: 'Dataverse', scopes: ['user_impersonation'] } : null)
    if (known) add(known.scopes.length ? `${known.resource} (${known.scopes.join(', ')})` : known.resource)
    else if (SCOPE_NAME.test(scope)) add(scope)
  }
  return listed.length ? listed.join(', ') : undefined
}

function rolesText(permission: Permission): string {
  return getRolesWithPermission(permission).map(role => PORTAL_ROLE_LABELS[role]).join(' or ')
}

function navigationRolesText(): string {
  return `${Object.values(NAVIGATION_ROLE_NAMES).join(', ')}, or the Portal Admin app role`
}

function requestText(heading: string, body: string, cause: AccessCause): string {
  return `${heading}\n\n${body}\n\nGuide: ${guideUrl(cause)}`
}

function isStorageReason(value: unknown): value is StorageReason {
  return typeof value === 'string' && (STORAGE_REASONS as readonly string[]).includes(value)
}

function pickAction(
  options: AccessOptions,
  preferred: AccessAction,
  cause: AccessCause,
): AccessAction {
  if (preferred.kind !== 'retry') return preferred
  return options.canRetry ? preferred : { kind: 'guide', label: 'Open the permissions guide', text: guideUrl(cause) }
}

/** Builds the state for a cause the server already named. */
export function accessStateForCause(input: AccessCauseInput, options: AccessOptions): AccessState {
  const cause: AccessCause = (ACCESS_CAUSES as readonly string[]).includes(input.cause) ? input.cause : 'service_unavailable'
  const subject = options.subject.trim() || 'this page'
  const guide = { label: 'Open the permissions guide', href: guideUrl(cause) }
  const base = { cause, guide }
  const guideAction: AccessAction = { kind: 'guide', label: 'Open the permissions guide', text: guide.href }
  const copy = (text: string): AccessAction => ({ kind: 'copy-request', label: 'Copy a request for your admin', text })
  const signIn: AccessAction = { kind: 'sign-in', label: 'Sign in again' }

  switch (cause) {
    case 'portal_permission': {
      const permission = isPortalPermission(input.requiredPermission) ? input.requiredPermission : null
      const requirement = input.navigation
        ? `An Entra role of ${navigationRolesText()}`
        : permission ? `${permission}: ${rolesText(permission)}` : undefined
      const roles = input.navigation ? navigationRolesText() : permission ? rolesText(permission) : 'a role that includes it'
      const fixer: AccessFixer = input.navigation ? 'entra_admin' : 'portal_admin'
      return {
        ...base,
        tone: 'warning',
        title: input.navigation ? 'Your account does not have Power Platform access' : 'Your portal role does not include this',
        summary: input.navigation
          ? `Access to ${subject} needs one of these Entra roles: ${navigationRolesText()}. Your account has none of them.`
          : permission
            ? `Showing ${subject} needs the ${permission} permission. It is included in ${roles}.`
            : `Showing ${subject} needs a permission your portal role does not include.`,
        fixer,
        fixerLabel: FIXER_LABELS[fixer],
        requirement,
        action: copy(requestText(
          'Request: portal access',
          input.navigation
            ? `I cannot open ${subject} in the Power Platform & Copilot Studio portal. It needs one of these: ${navigationRolesText()}. Please grant the role that fits my job, then I will sign out and back in.`
            : `I cannot open ${subject} in the Power Platform & Copilot Studio portal. It needs the portal permission "${permission ?? 'not named by the portal'}", which ${roles} includes. Please assign me one of those roles, then I will sign out and back in.`,
          cause,
        )),
        compactTitle: 'Role needed',
        compactNote: input.navigation
          ? 'Your Entra administrator can grant access.'
          : permission ? `Needs ${roles}. Ask your portal administrator.` : 'Ask your portal administrator.',
      }
    }
    case 'consent_required': {
      const requirement = describeRequiredScopes(input.requiredScopes)
      return {
        ...base,
        tone: 'warning',
        title: 'Admin consent is needed',
        summary: `Showing ${subject} uses a Microsoft service that an Entra administrator has not approved for this portal${requirement ? `: ${requirement}` : ''}. Signing in again will not fix this.`,
        fixer: 'entra_admin',
        fixerLabel: FIXER_LABELS.entra_admin,
        requirement,
        action: copy(requestText(
          'Request: admin consent',
          `The Power Platform & Copilot Studio portal cannot load ${subject} for me because admin consent has not been granted in our Microsoft Entra tenant${requirement ? ` for ${requirement}` : ''}. Please review it and grant only the minimum delegated permission, then tell me so I can retry.`,
          cause,
        )),
        compactTitle: 'Consent needed',
        compactNote: 'Your Entra administrator must grant consent.',
      }
    }
    case 'interaction_required':
      return {
        ...base,
        tone: 'warning',
        title: 'An extra sign-in step is needed',
        summary: `Microsoft needs another sign-in step for your account, such as multifactor authentication or a Conditional Access check, before ${subject} can be read. Nothing is retried automatically.`,
        fixer: 'you',
        fixerLabel: FIXER_LABELS.you,
        action: signIn,
        compactTitle: 'Extra sign-in needed',
        compactNote: 'Sign in again and finish the extra step.',
      }
    case 'session_expired':
      return {
        ...base,
        tone: 'warning',
        title: 'Your sign-in expired',
        summary: `Your portal session ended, so ${subject} could not be loaded. Signing in again returns you to this page.`,
        fixer: 'you',
        fixerLabel: FIXER_LABELS.you,
        action: signIn,
        compactTitle: 'Sign-in expired',
        compactNote: 'Open this page to sign in again.',
      }
    case 'service_denied':
      return {
        ...base,
        tone: 'warning',
        title: 'Microsoft denied access',
        summary: `A Microsoft service refused your account for ${subject}. Your Power Platform Administrator role may be inactive (activate it in PIM if your organization requires that), or the portal's delegated permissions may be incomplete.`,
        fixer: 'entra_admin',
        fixerLabel: FIXER_LABELS.entra_admin,
        action: copy(requestText(
          'Request: Power Platform access',
          `A Microsoft service denied my account access to ${subject} through the Power Platform & Copilot Studio portal. Please confirm I hold an active Power Platform Administrator role in this tenant and that the portal's delegated permissions are approved.`,
          cause,
        )),
        compactTitle: 'Denied by Microsoft',
        compactNote: 'Microsoft refused this account. Open the page for details.',
      }
    case 'dataverse_role': {
      const role = DATAVERSE_ROLE_NAMES.find(name => name === input.requiredRole)
      const needed = role ? `the ${role} security role` : 'a Dataverse security role that includes it'
      return {
        ...base,
        tone: 'warning',
        title: 'A Dataverse security role is needed',
        summary: `Dataverse refused your account when the portal tried to read ${subject}. It needs ${needed} in this environment. Signing in again will not fix this.`,
        fixer: 'environment_admin',
        fixerLabel: FIXER_LABELS.environment_admin,
        requirement: role ? `${role} security role in this environment` : undefined,
        action: copy(requestText(
          'Request: Dataverse security role',
          `I cannot read ${subject} in the Power Platform & Copilot Studio portal because Dataverse refused my account in this environment. Please assign me ${role ? `the ${role} security role` : 'a security role that includes read access'} there, then I will reload.`,
          cause,
        )),
        compactTitle: 'Environment role needed',
        compactNote: 'Ask an administrator of this environment.',
      }
    }
    case 'service_unavailable':
      return {
        ...base,
        tone: 'danger',
        title: 'This could not be read right now',
        summary: `A Microsoft service did not return ${subject}. This is not a permission problem and nothing is known to be missing, so try again in a few minutes.`,
        fixer: 'you',
        fixerLabel: FIXER_LABELS.you,
        action: pickAction(options, { kind: 'retry', label: 'Try again' }, cause),
        compactTitle: 'Not reachable',
        compactNote: 'Microsoft did not respond. Try again shortly.',
      }
    case 'storage_unavailable':
      return {
        ...base,
        tone: 'danger',
        title: 'Portal storage is unavailable',
        summary: `Showing ${subject} needs the portal's own storage, which is not answering. This is not the same as having no data, and nothing was lost by this message.`,
        fixer: 'operator',
        fixerLabel: FIXER_LABELS.operator,
        detail: isStorageReason(input.storageReason) ? REASON_TEXT[input.storageReason] : undefined,
        action: pickAction(options, { kind: 'retry', label: 'Try again' }, cause),
        compactTitle: 'Storage unavailable',
        compactNote: 'Ask your portal operator to check storage.',
      }
    case 'not_configured':
      return {
        ...base,
        tone: 'info',
        title: 'This feature is not set up',
        summary: `Showing ${subject} needs a setting that the portal operator has not configured yet.`,
        fixer: 'operator',
        fixerLabel: FIXER_LABELS.operator,
        action: guideAction,
        compactTitle: 'Not set up',
        compactNote: 'Your portal operator has not configured this.',
      }
    case 'no_data':
      return {
        ...base,
        tone: 'info',
        title: 'Nothing to show yet',
        summary: `The portal read ${subject} successfully and nothing has been recorded.`,
        fixer: 'you',
        fixerLabel: FIXER_LABELS.you,
        action: { kind: 'none', label: '' },
        compactTitle: 'No data yet',
        compactNote: 'Nothing has been recorded yet.',
      }
  }
}

const SESSION_REASONS = new Set(['no_session', 'no_user_token', 'token_expired', 'invalid_grant'])

/**
 * Classifies a failed response. Returns `null` when the failure is not an
 * access problem, including the separate device-code and Azure DevOps
 * identities, so the page keeps its own message.
 */
export function resolveAccessState(failure: AccessFailure, options: AccessOptions): AccessState | null {
  const fields = asFields(failure.body)
  const status = failure.status
  const make = (cause: AccessCause, extra: Omit<AccessCauseInput, 'cause'> = {}) =>
    accessStateForCause({ cause, ...extra }, options)

  if (fields.requiresDeviceAuth === true || fields.requiresDevOpsAuth === true) return null

  const reason = typeof fields.reason === 'string' ? fields.reason : undefined
  const code = typeof fields.code === 'string' ? fields.code : undefined
  const requiredScopes = fields.requiredScopes

  if (fields.consentRequired === true || reason === 'consent_required') return make('consent_required', { requiredScopes })
  if (fields.interactionRequired === true || reason === 'obo_failed') return make('interaction_required')

  if (code === 'portal_permission_required' && isPortalPermission(fields.requiredPermission)) {
    return make('portal_permission', { requiredPermission: fields.requiredPermission })
  }
  if (code === 'inventory_forbidden') return make('service_denied')
  if (code === 'dataverse_role_required') {
    return make('dataverse_role', { requiredRole: typeof fields.requiredRole === 'string' ? fields.requiredRole : undefined })
  }
  if (code === 'inventory_unavailable' || code === 'dataverse_unavailable') return make('service_unavailable')
  if (code === 'storage_unavailable') {
    return make('storage_unavailable', { storageReason: typeof fields.storageReason === 'string' ? fields.storageReason : undefined })
  }
  if (code === 'audit_storage_unavailable' || code === 'not_configured' || fields.notConfigured === true) {
    return make('not_configured')
  }

  if (status === 401 || fields.requiresAuth === true || fields.error === 'reauth_required' || (reason && SESSION_REASONS.has(reason))) {
    return make('session_expired')
  }
  if (status === 403 && isPortalPermission(fields.requiredPermission)) {
    return make('portal_permission', { requiredPermission: fields.requiredPermission })
  }
  return null
}
