/**
 * Scope map for delegated-token acquisition.
 *
 * Every user-triggered Graph / ARM / Exchange / Power Platform request that
 * goes through {@link import('./tokens').getGraphTokenForUser} (and the
 * higher-level `getGraphClientForUser`, `getAzureTokenForUser`, etc.) should
 * be associated with the **minimum** scope it needs.
 *
 * For most read-only Graph reads, `.default` is enough because the user has
 * been consented for the app's static delegated scopes. For writes, list the
 * specific delegated scope so it shows up in incremental-consent prompts when
 * a tenant has not yet consented.
 *
 * This file is the single canonical place new routes register their scope
 * needs — keep it small and grouped.
 */

export const DELEGATED_SCOPES = {
  /** Graph "use whatever the user has been consented to" — fine for most reads. */
  graphDefault: ['https://graph.microsoft.com/.default'] as const,

  // ----- Graph reads -----
  graphUserRead: ['User.Read'] as const,
  graphUserReadAll: ['User.Read.All'] as const,
  graphDirectoryReadAll: ['Directory.Read.All'] as const,
  graphGroupReadAll: ['Group.Read.All'] as const,
  graphAuditLogReadAll: ['AuditLog.Read.All'] as const,
  graphReportsReadAll: ['Reports.Read.All'] as const,
  graphDeviceReadAll: ['Device.Read.All'] as const,

  // ----- Graph writes -----
  graphUserReadWriteAll: ['User.ReadWrite.All'] as const,
  graphGroupReadWriteAll: ['Group.ReadWrite.All'] as const,
  graphRoleManagementReadWriteDirectory: ['RoleManagement.ReadWrite.Directory'] as const,
  graphDeviceManagementManagedDevicesReadWrite: ['DeviceManagementManagedDevices.ReadWrite.All'] as const,

  // ----- ARM (Azure Resource Manager) -----
  armUserImpersonation: ['https://management.azure.com/user_impersonation'] as const,
  armDefault: ['https://management.azure.com/.default'] as const,

  // ----- Exchange Online -----
  exchangeUserImpersonation: ['https://outlook.office365.com/EWS.AccessAsUser.All'] as const,
  exchangeDefault: ['https://outlook.office365.com/.default'] as const,

  // ----- M365 Admin Center (internal admin.microsoft.com APIs) -----
  adminCenterDefault: ['https://admin.microsoft.com/.default'] as const,

  // ----- Azure AI Foundry (project data plane: services.ai.azure.com) -----
  aiFoundryDefault: ['https://ai.azure.com/.default'] as const,
  aiFoundryUserImpersonation: ['https://ai.azure.com/user_impersonation'] as const,

  // ----- Power Platform / PowerApps Service -----
  /**
   * Preferred Power Platform admin resource for delegated access.
   * Keep BAP as the fallback only for endpoints that still require it.
   */
  powerPlatformApiDefault: ['https://api.powerplatform.com/.default'] as const,
  /**
   * The legacy BAP host accepts PowerApps Service delegated tokens. BAP is an
   * endpoint alias, not a separately consentable resource for custom clients.
   */
  bapDefault: ['https://service.powerapps.com/.default'] as const,
  powerAppsDefault: ['https://service.powerapps.com/.default'] as const,
  fabricDefault: ['https://api.fabric.microsoft.com/.default'] as const,

  // ----- Microsoft Defender XDR (Microsoft Threat Protection) -----
  // Audience `https://api.security.microsoft.com`; delegated scopes
  // `Incident.Read` / `AdvancedHunting.Read`. It does NOT cover the Defender
  // for Endpoint APIs (alerts, machines, TVM, investigations) even though they
  // are served from the same host — those reject this token with 403.
  defenderDefault: ['https://api.security.microsoft.com/.default'] as const,

  // ----- Microsoft Defender for Endpoint (WindowsDefenderATP) -----
  // Defender for Endpoint APIs require the legacy WindowsDefenderATP audience
  // even when called at `api.security.microsoft.com`. Delegated scopes are
  // `Alert.Read`, `Machine.Read`, `Vulnerability.Read`, `Software.Read`,
  // `SecurityRecommendation.Read`, and `Score.Read`.
  // https://learn.microsoft.com/defender-endpoint/api/exposed-apis-create-app-nativeapp
  defenderEndpointDefault: ['https://api.securitycenter.microsoft.com/.default'] as const,

  // ----- Microsoft Work IQ (Microsoft 365 Copilot APIs) -----
  // Work IQ is delegated-only; application-only tokens are rejected. The token
  // audience is `api://workiq.svc.cloud.microsoft`, and `.default` resolves
  // against the standalone oauth2PermissionGrant created by
  // scripts/bootstrap-consent.mjs rather than requiredResourceAccess — Work IQ
  // would otherwise be an 11th external API, past Entra's hard cap of 10.
  // See docs/DELEGATED-PERMISSION-GAPS.md.
  workIqDefault: ['api://workiq.svc.cloud.microsoft/.default'] as const,
  workIqAgentAsk: ['api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask'] as const,

  // ----- Microsoft Purview / Compliance Manager -----
  // The Compliance Manager API's resource identifier is still
  // `compliance.microsoft.com` even though the admin UI has moved to
  // https://purview.microsoft.com — do not change this to match the portal
  // rebrand, it would break token acquisition. See docs/DELEGATED-PERMISSION-GAPS.md.
  purviewComplianceDefault: ['https://compliance.microsoft.com/.default'] as const,

  // ----- Microsoft Purview data governance (Data Map, scanning, Unified Catalog) -----
  // The "Azure Purview" first-party API, identifier URI `https://purview.azure.net`,
  // serves every Purview data plane (`{account}.purview.azure.com` and the tenant
  // endpoint `api.purview-service.microsoft.com`). It is delegated-only here: the
  // signed-in user's collection and Unified Catalog roles decide what is returned.
  // This is a DIFFERENT audience from `purviewComplianceDefault` above.
  purviewDataGovernanceDefault: ['https://purview.azure.net/.default'] as const,

  // ----- Azure OpenAI / Cognitive Services data plane -----
  cognitiveServicesDefault: ['https://cognitiveservices.azure.com/.default'] as const,

  // ----- Azure SRE Agent data plane -----
  // The agent data plane (`https://<agent>.<region>.azuresre.dev/api/v1/**`)
  // authorizes with Azure RBAC on the `Microsoft.App/agents` resource, so a
  // delegated token means the signed-in administrator's own role assignments
  // apply and the agent attributes the read to the real user. The audience is
  // `https://azuresre.dev`, distinct from ARM.
  sreAgentDefault: ['https://azuresre.dev/.default'] as const,

  // ----- Azure Monitor query APIs -----
  // Covers Application Insights too: components are queried resource-centrically
  // via Azure Monitor Logs, which authenticates against this resource. The former
  // `appInsightsDefault` (`https://api.applicationinsights.io/.default`) was
  // removed so the Application Insights API could be dropped from the app
  // registration, freeing one of Entra's 10 external-API slots. See
  // docs/power-platform-api-permissions.md.
  logAnalyticsDefault: ['https://api.loganalytics.io/.default'] as const,

  // ----- Power Platform admin analytics (Data export configuration) -----
  // Undocumented resource behind the Power Platform admin center "Data export"
  // page. Optional: when the signed-in app has no consent for it, the Environment
  // telemetry page falls back to inferring destinations from readable telemetry.
  adminAnalyticsDefault: ['https://adminanalytics.powerplatform.microsoft.com/.default'] as const,
} as const

export type DelegatedScopeKey = keyof typeof DELEGATED_SCOPES

/** Convenience: resolve a scope key (or raw scope array) to a string[]. */
export function resolveScopes(
  scopes: DelegatedScopeKey | readonly string[] | string[]
): string[] {
  if (typeof scopes === 'string') {
    const known = (DELEGATED_SCOPES as Record<string, readonly string[] | undefined>)[scopes]
    if (known) return [...known]
    return [scopes]
  }
  return [...scopes]
}
