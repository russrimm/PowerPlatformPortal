# Power Platform API permissions setup

This guide applies to the **standalone Power Platform & Copilot Studio portal**.
Use a dedicated registration and fresh credentials, not the source portal's
registration, consent grants, exports, or authentication caches. No consent
bootstrap scripts, consent-monitoring workflows, or deployment automation are
included in this extraction.

## Register the web application

1. In Microsoft Entra admin center, create an app registration. Choose
   **Accounts in any organizational directory** for cross-organization sign-in.
   For an intentionally single-organization deployment, use that organization
   and set `AUTH_SIGNIN_TENANT_ID` to its GUID. Personal Microsoft accounts are
   not supported.
2. Under **Authentication**, add a **Web** platform with
   `http://localhost:3100/api/auth/callback/azure-ad`. Replace the entire origin
   for a different port or deployment. Use HTTPS for hosted deployments.
   Register the canonical root URI as well if Entra federated logout should
   return there; otherwise Entra can finish on its own confirmation page.
   This is a confidential web client: do not enable implicit ID/access-token
   grants or public-client flows for the portal.
3. Create a client credential and securely record its **value**, not its secret
   ID. Set `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`,
   `AUTH_URL`, and a newly generated `AUTH_SECRET` as described in the
   [README](../README.md#local-setup). Keep credential expiration and rotation
   under operator control.
4. Configure only the delegated APIs needed below. An authorized administrator
   must approve permissions in **each intended organization**, subject to its
   consent policy. A multitenant registration alone does not establish a service
   principal, consent, registry admission, portal RBAC, or provider roles there.
5. Configure [portal app roles](rbac-entra-app-roles.md) and provider roles
   separately, then perform a fresh interactive sign-in as the intended account.
   Do not grant roles or consent solely to make a local test pass.

The default sign-in authority is `organizations`. The verified issuing
organization, not `AZURE_TENANT_ID` or an email/domain hint, binds the interactive
session. `AZURE_TENANT_ID` remains configuration for background/home services.
An explicitly selected resource tenant still needs registry admission and
per-tenant authorization; unsupported secondary delegated inventory fails
explicitly rather than using the deployment tenant.

Only the commercial/public cloud is supported by the current hardcoded
`login.microsoftonline.com`, Graph, ARM, Power Platform, and
`*.crm[N].dynamics.com` hosts. Sovereign clouds (including GCC High, DoD, and
China) require a separately implemented and validated authority/audience/host
mapping, not just another tenant ID.

## Delegated resource inventory

Interactive sign-in requests `openid profile email offline_access` and Graph
`User.Read`. Additional `.default` requests use **existing approved delegated
permissions for that resource**; `.default` is not a permission grant.
Microsoft's service and the signed-in user's roles remain the final authority.

| Feature | Resource / requested audience | Permissions and independent access |
| --- | --- | --- |
| Sign-in and profile | Microsoft Graph, `https://graph.microsoft.com` | `User.Read`; OIDC and offline access as above |
| User/group pickers and directory lookup | Microsoft Graph | Feature-appropriate `User.Read.All`, `Group.Read.All`, or `Directory.Read.All`; avoid granting all three by default |
| Audit reports | Microsoft Graph | Audit-query permissions for the particular Graph operation, appropriate audit roles, licensing, and retention; `AuditLog.Read.All` alone does not authorize every audit-query API |
| Environment discovery, Power Apps management, legacy BAP | PowerApps Service, application ID `475226c6-020e-4fb2-8a90-7a972cbfc1d4`; `https://service.powerapps.com/.default` | Delegated `user_impersonation` and the user's environment/Power Platform roles |
| Modern inventory, governance, licensing, Copilot Studio | Power Platform API, application ID `8578e004-a5c6-46e7-913e-12f58912df43`; `https://api.powerplatform.com/.default` | Granular scopes for the API namespace/operation, not `user_impersonation`; see below |
| Power Automate flows | Microsoft Flow Service, application ID `7df0a125-d3be-4c96-aa54-591f83ff541c`; `https://service.flow.microsoft.com//.default` | Delegated `Flows.Read.All` to list and inspect flows and connectors; add `Flows.Manage.All` only to delete or share flows; see [Microsoft Flow Service consent](#microsoft-flow-service-consent) |
| Dataverse tables, solutions, transcripts, security and ALM | Dataverse (also shown as Dynamics CRM or Common Data Service), application ID `00000007-0000-0000-c000-000000000000`; the selected organization's root Dataverse URL with `/.default` | Delegated `user_impersonation`, plus the signed-in user's Dataverse table/security roles and solution privileges in each environment; see [Dataverse consent and environment access](#dataverse-consent-and-environment-access) |
| Subscriptions, billing, cost and ARM-backed reports | `https://management.azure.com/.default` | Azure Service Management delegated `user_impersonation` and appropriate subscription/billing RBAC |
| Copilot Studio Application Insights queries | Azure Monitor Logs, `https://api.loganalytics.io/.default` | API's delegated data-read access and readable component/workspace resources; partial-access results are not complete evidence |
| Copilot Studio botmanagement/App Insights configuration | Power Virtual Agents, `96ff4394-9197-43aa-b393-6a41652e21f8/.default` | Provider-approved delegated `user_impersonation` for this audience; availability/consent can be restricted |
| Environment telemetry | Azure Resource Manager `https://management.azure.com/.default` (Resource Graph) and Azure Monitor Logs `https://api.loganalytics.io/.default`; optionally the undocumented Power Platform admin analytics service `https://adminanalytics.powerplatform.microsoft.com/.default` | Azure Service Management `user_impersonation`, Log Analytics API `Data.Read`, and the user's own Azure RBAC; the admin analytics audience is optional and may not be available to a custom registration; see [Environment telemetry](#environment-telemetry) |
| Optional assistant and Managed Apps generation | `https://cognitiveservices.azure.com/.default` or the supported Azure AI endpoint's audience | Appropriate inference RBAC, compatible deployment, and any resource-specific delegated requirements |

Match API application IDs when similar display names appear in Entra.
`api.bap.microsoft.com` is a service endpoint, not a separate custom-client
consent target: this app uses a PowerApps Service token there.

### Microsoft Flow Service consent

The Flows pages call `api.flow.microsoft.com` with a Microsoft Flow Service
token. Microsoft's [flow widget guidance](https://learn.microsoft.com/power-automate/developer/embed-flow-dev#configure-your-client-application)
describes the delegated permissions as read flows, manage flows, read
activities, and read or manage approvals. Microsoft does not publish a
per-endpoint scope table for this API and does not support it for general use,
so the mapping below is the least privilege the portal asks an administrator
to grant, not a Microsoft guarantee.

| Portal operation | Delegated permission |
| --- | --- |
| List flows, inspect a flow definition, list connectors, list run-only users | `Flows.Read.All` |
| Delete a flow, share a flow (change owners) | `Flows.Manage.All` |

The portal shows "Admin consent required for the Microsoft Flow Service API"
when Entra rejects the token request with `AADSTS65001` (consent not granted).
Consent is evaluated in the organization the user signed in to, which is not
necessarily the one that owns the app registration. To fix it:

1. In the registration's home organization, confirm the permission is listed:
   **App registrations** > the portal > **API permissions** > **Add a
   permission** > **APIs my organization uses** > **Microsoft Flow Service** >
   **Delegated permissions**. The API appears in that picker only after at
   least one user in the organization has signed in to Power Automate.
2. In each organization where users sign in, an administrator grants consent
   under **Enterprise applications** > the portal > **Permissions** >
   **Grant admin consent**. That button approves everything the registration
   lists, so review the list first. To approve only the Flow permissions above,
   create the tenant-wide delegated grant for Microsoft Flow Service through
   Microsoft Graph (`oauth2PermissionGrants`) instead.

The double slash in `https://service.flow.microsoft.com//.default` is
intentional: the API's identifier URI is `https://service.flow.microsoft.com/`
and Microsoft requires the audience to match exactly, trailing slash included.
It does not cause consent errors.

### Dataverse consent and environment access

Dataverse calls depend on two independent things. Only the first is an Entra
administrator task.

1. **Tenant consent (Entra).** The portal requests a token for each environment
   with `<environment URL>/.default`. Those URLs resolve to the first-party
   Dataverse application, so one tenant-wide delegated grant of
   `user_impersonation` covers every environment in the organization. It is not
   granted per environment. Without it, Entra rejects the token request with
   `AADSTS65001`. The portal then shows "Admin consent required for the
   Dataverse API" (the Copilot Studio agent list says Dataverse details need
   administrator consent). Signing in again does not fix this.
2. **Environment access (Dataverse).** Once a token is issued, Dataverse applies
   the signed-in user's own security roles. A user with no user record or role in
   an environment gets HTTP 401/403 for that environment only (for example
   `UserNotMemberOfOrg`, `0x80072560`, or a missing privilege). A consent grant
   does not change this. Add the user in that environment under **Power Platform
   admin center** > **Environments** > the environment > **Settings** > **Users +
   permissions** > **Users**, then assign a security role that carries the needed
   privileges.

To fix the consent gap, follow the same two steps as for
[Microsoft Flow Service](#microsoft-flow-service-consent), choosing **Dataverse**
(listed as **Dynamics CRM** in some tenants) and the delegated permission
`user_impersonation`. To approve only that permission, create the tenant-wide
grant through Microsoft Graph (`oauth2PermissionGrants` with `consentType`
`AllPrincipals`, the portal's enterprise application as `clientId`, the Dataverse
service principal as `resourceId`, and `scope` `user_impersonation`) instead of
using **Grant admin consent**.

The portal does not use a privileged Dataverse application user as a fallback
when a user's delegated read/write is denied. Configuring `DATAVERSE_*` does not
grant the interactive user additional access, and an application user cannot
repair a missing consent grant or a missing user role.

#### Conversation transcript access

The Copilot Studio agent list counts sessions from the Dataverse Conversation
Transcript table, which needs its own privilege. Per
[Secure your Copilot Studio projects](https://learn.microsoft.com/microsoft-copilot-studio/guidance/sec-gov-phase3#assign-copilot-studio-authoring-permissions-by-using-security-roles),
only **System Administrator** (organization-wide) and **Bot Transcript Viewer**
(user-level read) can read it; **Environment Maker** and **System Customizer**
cannot. Without it Dataverse returns HTTP 403 with `0x80040220` (missing
`prvReadconversationtranscript`), and the page says the account has no read
access to conversation transcripts in that environment. Counts stay unavailable
there until an administrator assigns **Bot Transcript Viewer**.

- Assign it per user, not to everyone. In the default environment every
  licensed user is an Environment Maker, and the role exposes conversation
  content (see
  [Share agents with other users](https://learn.microsoft.com/microsoft-copilot-studio/admin-share-bots#assign-the-bot-transcript-viewer-security-role-during-agent-sharing)).
- Its read is user-level, so counts cover agents the user created or that are
  shared with them. Environment-wide counts need an organization-level read of
  the Conversation Transcript table (for example System Administrator).
- Counts also read 0 when the environment does not save transcripts in
  Dataverse or retention has deleted them; see
  [Control transcript access and retention](https://learn.microsoft.com/microsoft-copilot-studio/admin-transcript-controls).
- An environment where the table does not exist (HTTP 404) is not reported.

### Environment telemetry

The Environment telemetry page reads Application Insights with your own token,
so it needs delegated consent for the portal **and** your own Azure access. All
steps below are **not executed** by this repository; replace every placeholder.

Delegated consent, once per organization (an administrator, in the portal's
**App registrations** > **API permissions**, then **Grant admin consent** after
reviewing the list):

- **Log Analytics API** (Azure Monitor Logs): delegated `Data.Read`. Reading
  telemetry fails with "Administrator consent required" until it is granted.
- **Azure Service Management**: delegated `user_impersonation`, used by Azure
  Resource Graph to list the Application Insights resources you can read.
- **PowerApps Service**: delegated `user_impersonation` (already needed to list
  environments).
- Optional: the undocumented Power Platform admin analytics service is the only
  source of the *configured* Data export destination. Do not create ad hoc grants
  or borrow a first-party client to reach it; if it is not offered for your
  registration, the page falls back to destinations inferred from telemetry and
  says so.

Azure RBAC for each admin who uses the page (an Azure administrator runs these;
the page never changes roles):

```powershell
# NOT EXECUTED. Lets Azure Resource Graph list the components in a subscription.
az role assignment create --assignee "<user-object-id>" --role "Reader" --scope "/subscriptions/<subscription-id>"
# NOT EXECUTED. Lets the user query one Application Insights resource.
az role assignment create --assignee "<user-object-id>" --role "Monitoring Reader" --scope "<application-insights-resource-id>"
# NOT EXECUTED. Needed when the component's workspace requires workspace permissions.
az role assignment create --assignee "<user-object-id>" --role "Log Analytics Reader" --scope "<log-analytics-workspace-resource-id>"
```

The Data export package itself can only be created by someone who is a Power
Platform or Dynamics 365 administrator **and** an environment admin, and the
environment must be managed ([Export data to Application Insights](https://learn.microsoft.com/power-platform/admin/set-up-export-application-insights)).
Insufficient Azure access is reported as such (never as an empty chart);
partial-access results are flagged because they are not complete evidence. See
[Azure Monitor Logs resource queries](https://learn.microsoft.com/azure/azure-monitor/logs/api/azure-resource-queries#partial-access).

### Power Platform API namespaces

Use the [current REST reference](https://learn.microsoft.com/rest/api/power-platform/)
for the **exact operation's** delegated permissions and preview availability.
Examples reflected in the retained feature surface include:

| Namespace | Scope examples |
| --- | --- |
| Resource Query | `ResourceQuery.Resources.Read` |
| Environment management | `EnvironmentManagement.Environments.Read`, `EnvironmentManagement.Settings.Read`, `EnvironmentManagement.Groups.Read`; corresponding write scopes only for enabled mutations |
| Licensing | `Licensing.Allocations.Read`, `Licensing.BillingPolicies.Read`, `Licensing.IsvContracts.Read`; corresponding write scopes when required |
| App management | `AppManagement.ApplicationPackages.Read`, `AppManagement.ApplicationPackages.Install` |
| Power Automate / Power Apps | `PowerAutomate.Flows.Read`, `PowerApps.Apps.Read`; write/manage scopes only for the chosen operations |
| Copilot Studio | Operation-specific `CopilotStudio.MakerOperations.*` or `CopilotStudio.AdminActions.Invoke` |
| Connectivity | `Connectivity.Connections.Read`, `Connectivity.Connectors.Read`; write scopes for enabled changes |
| Governance / authorization | Relevant policy, cross-tenant report, Copilot governance, and role-assignment read/write scopes |

Do not treat this list as a bulk grant manifest or proof that a preview
operation is supported in a particular tenant. Some reports use ARM-backed
exchanges in addition to the Power Platform API, and can require Azure
Conditional Access/MFA even when Resource Query consent is present.

Copilot Credit reporting uses the two report types and asynchronous operation
contracts described in [the README](../README.md#copilot-credit-reporting).
Check its linked Microsoft tutorial and each report operation's current
permission requirements rather than assuming a general inventory grant also
authorizes report generation or downloads.

### Restricted or undiscoverable permissions

The regional botmanagement API uses a different audience from the general Power
Platform API. A token for the latter cannot substitute for Power Virtual Agents.
If the resource/scope is not offered for your registration in Entra, consult
Microsoft and the organization's identity administrator about supported access.
Do not create ad hoc `oauth2PermissionGrant` objects, borrow a first-party
client's credentials, or bypass consent to make the feature appear functional.
This standalone application includes no script that grants that permission.

## Feature prerequisites

- **Readiness and ALM:** environment discovery and solution/pipeline-host reads
  run under delegated provider access. Pipeline-host Dataverse roles and sharing
  are separate from portal RBAC. Local SARIF imports do not submit Microsoft
  Checker jobs; generated PAC commands are operator handoffs, not commands
  executed by the web server.
- **Cross-tenant solutions:** each directory must separately approve the
  applicable PowerApps Service/Dataverse delegated permissions, and the operator
  needs solution privileges in each environment. Registry membership does not
  create those grants. Never silently substitute the home tenant.
- **Solution details:** denied reads of publisher, components, history,
  connection references, variables, or dependencies must be treated as
  unavailable sections, not proof that the solution has none.
- **Managed Apps:** follow the [worker runbook](managed-apps-worker.md), including
  separate enrollment and external-artifact enablement. `pnpm dev` does not
  start the worker.
- **Human review and durable stores:** follow
  [environment configuration](ENVIRONMENT-VARIABLES.md). Production callbacks
  require the dedicated connector secret, valid scoped payloads, and Redis.

## Troubleshooting without broadening access

| Symptom | Action |
| --- | --- |
| Redirect URI mismatch / AADSTS50011 | Match scheme, host, port, path, and Web platform against `AUTH_URL` and `/api/auth/callback/azure-ad`; restart after configuration changes |
| Wrong account/organization | Use the account chooser and inspect the portal's verified account/tenant display; do not change UPN hints to grant access |
| AADSTS65001 / `consentRequired` | Identify the failed **resource audience** and have its administrator review the minimum delegated consent in that organization |
| Dataverse HTTP 401/403 or "not a member of the organization" after a token was issued | The signed-in user lacks a user record or security role in that environment; add them there (see [Dataverse consent and environment access](#dataverse-consent-and-environment-access)). Tenant consent does not fix this |
| AADSTS50076 / `interactionRequired`, possibly nested in S2S33107 | Complete interactive Azure MFA/Conditional Access in the same organization; this is not automatically a lost portal session |
| Provider HTTP 403 | Check the selected environment/tenant, active PIM/provider role, API availability, and license; do not infer missing consent or widen permissions from status alone |
| `SessionConfigurationChanged`, expired or lost session | Sign in again after credential/configuration changes or a development restart; process-local token state does not survive restart |
| Viewer cannot mutate | Expected: use a deliberately assigned operator/admin portal role and the required provider role; do not change the default role to admin |
| Analytics empty or incomplete | Check transcript/telemetry enablement, retention, workspace access, report dates, and explicit coverage indicators; an authorized empty response is not proof of complete coverage |

Do not share raw tokens, OAuth callback query strings, network captures,
connector callback URLs, or private logs when diagnosing failures. Summarize
safe error codes and resource names instead. Resource-consent/MFA errors must
not trigger automatic sign-out/retry loops for a still-valid portal session.

## References

- [Power Platform API authentication](https://learn.microsoft.com/power-platform/admin/programmability-authentication-v2) (use this portal's Web callback above, not the SDK guide's native-client redirect)
- [Power Platform delegated permission reference](https://learn.microsoft.com/power-platform/admin/programmability-permission-reference)
- [Use OAuth authentication with Microsoft Dataverse](https://learn.microsoft.com/power-apps/developer/data-platform/authenticate-oauth)
- [Create an oAuth2PermissionGrant](https://learn.microsoft.com/graph/api/oauth2permissiongrant-post)
- [Power Platform REST reference](https://learn.microsoft.com/rest/api/power-platform/)
- [Microsoft identity platform account types](https://learn.microsoft.com/entra/identity-platform/v2-supported-account-types)
- [App registration redirect URI restrictions](https://learn.microsoft.com/entra/identity-platform/reply-url)
- [Environment configuration](ENVIRONMENT-VARIABLES.md)
- [Portal RBAC](rbac-entra-app-roles.md)
