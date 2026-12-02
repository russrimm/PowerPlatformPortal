/**
 * Browser-safe wording for a missing delegated-consent grant, shared by every
 * token helper that can raise one so the same gap reads the same on every page.
 *
 * The text never carries raw Entra output (AADSTS codes, trace or correlation
 * IDs, tenant IDs, tokens). Keep each message under 300 characters:
 * `describeClientApiError` drops longer details and shows a generic message.
 */

/**
 * Dataverse is served by the first-party Dataverse (formerly Dynamics CRM)
 * application, `00000007-0000-0000-c000-000000000000`. One tenant-wide grant of
 * its `user_impersonation` scope covers every environment in the organization.
 * Which records a user can read still depends on that user's own security roles
 * in each environment.
 */
export const DATAVERSE_CONSENT_PERMISSIONS = 'Dataverse (Dynamics CRM) user_impersonation'

/**
 * Tells an organization administrator which delegated permission to approve and
 * where. Consent is evaluated in the organization the user signed in to, which
 * can differ from the one that owns the app registration, so the steps point at
 * the enterprise application rather than the registration.
 */
export function adminConsentDetail(resourceName: string, permissions: string): string {
  return (
    `Admin consent required for the ${resourceName} API. ` +
    `An administrator of your organization must grant this portal the delegated ` +
    `permission ${permissions} in Entra admin center > Enterprise applications > ` +
    `this portal > Permissions.`
  )
}

/** The message shown when Entra reports no delegated Dataverse consent for the portal. */
export function dataverseConsentDetail(): string {
  return adminConsentDetail('Dataverse', DATAVERSE_CONSENT_PERMISSIONS)
}
