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
| Dataverse tables, solutions, transcripts, security and ALM | Selected organization's root Dataverse URL with `/.default` | Delegated `user_impersonation`; the signed-in user's Dataverse table/security roles and solution privileges |
| Subscriptions, billing, cost and ARM-backed reports | `https://management.azure.com/.default` | Azure Service Management delegated `user_impersonation` and appropriate subscription/billing RBAC |
| Copilot Studio Application Insights queries | Azure Monitor Logs, `https://api.loganalytics.io/.default` | API's delegated data-read access and readable component/workspace resources; partial-access results are not complete evidence |
| Copilot Studio botmanagement/App Insights configuration | Power Virtual Agents, `96ff4394-9197-43aa-b393-6a41652e21f8/.default` | Provider-approved delegated `user_impersonation` for this audience; availability/consent can be restricted |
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

The portal does not use a privileged Dataverse application user as a fallback
when a user's delegated read/write is denied. Configuring `DATAVERSE_*` does not
grant the interactive user additional access.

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

## When something is unavailable to you

Tiles and pages that cannot show something say why, who can fix it, and the one
thing to do next. The portal only explains: the server decides access, and the
message is built from fixed wording plus the static permission, role or scope
name the server reports. It never shows tenant IDs, user names, host names,
tokens or raw Microsoft errors. **Copy a request for your admin** only copies
text to your clipboard; it sends nothing and starts no approval workflow.

| You see | Cause | Who can fix it |
| --- | --- | --- |
| Role needed | [Your portal role does not include it](#your-portal-role-does-not-include-it) | Your portal administrator |
| Consent needed | [Admin consent is missing](#admin-consent-is-missing) | Your Entra administrator |
| Extra sign-in needed | [An extra sign-in step is required](#an-extra-sign-in-step-is-required) | You |
| Sign-in expired | [Your sign-in expired](#your-sign-in-expired) | You |
| Denied by Microsoft | [Microsoft denied access](#microsoft-denied-access) | You, then your Entra administrator |
| Not reachable | [A Microsoft service did not respond](#a-microsoft-service-did-not-respond) | You, by trying again |
| Storage unavailable | [Portal storage is unavailable](#portal-storage-is-unavailable) | Your portal operator |
| Not set up | [A feature is not set up](#a-feature-is-not-set-up) | Your portal operator |
| No data yet | [There is no data yet](#there-is-no-data-yet) | Nobody; nothing is wrong |

### Your portal role does not include it

The server rejected the request because your portal role lacks the permission
named in the message. Portal roles come from Entra app roles, directory roles,
group mappings or the email defaults described in
[Portal RBAC](rbac-entra-app-roles.md). The permissions the portal checks, and
the roles that include them, are:

| Permission | Roles that include it | Used for |
| --- | --- | --- |
| `portal.read`, `reports.view` | Portal Viewer, Portal Operator, Portal Admin | Reading pages and reports |
| `portal.write` | Portal Operator, Portal Admin | Changes such as alert settings and change freeze windows |
| `audit.view` | Portal Operator, Portal Admin | Admin activity and alert settings |
| `rbac.view` | Portal Operator, Portal Admin | Viewing role assignments |
| `rbac.manage` | Portal Admin | Managing roles and the storage health panel |

The home page area itself is shown to accounts with the Global Administrator,
Global Reader, Power Platform Administrator or Dynamics 365 Administrator Entra
role, or the Portal Admin app role. For example, the Admin activity tile on the
home page shows **Role needed** to a Portal Viewer, because that tile needs
`audit.view`. Ask your portal administrator to assign the role, then sign in
again.

### Admin consent is missing

Microsoft rejected the delegated token request because no administrator has
approved this portal for the named resource and scope in your organization
(`AADSTS65001`). Signing in again does not help. An Entra administrator reviews
and grants only the minimum delegated permission; see
[Delegated resource inventory](#delegated-resource-inventory) for the resource
and scope each feature uses, and
[Microsoft Flow Service consent](#microsoft-flow-service-consent) for the flows
steps. Then retry.

### An extra sign-in step is required

Microsoft requires multifactor authentication or a Conditional Access check
for the resource (`AADSTS50076`). This is not a lost portal session. Choose
**Sign in again**, finish the extra step in the same organization, and you return
to the page. The portal never repeats this automatically, so it cannot loop.

### Your sign-in expired

The portal session ended or its stored token can no longer be used. **Sign in
again** clears the portal's stale cookies, signs you in (often silently) and
returns you to the same page.

### Microsoft denied access

A Microsoft service returned HTTP 403 for your account, for example the Power
Platform inventory. Check that you hold an active Power Platform Administrator
role in the selected tenant (activate it in PIM if your organization requires
that), then sign in again. If access is still denied, ask your Entra
administrator to confirm the role and the portal's delegated permissions. A 403
alone does not prove that consent is missing.

### A Microsoft service did not respond

A Microsoft API returned an error or nothing at all. This is not a permission
problem and does not mean you have no items. Try again in a few minutes.

### Portal storage is unavailable

The portal's own store (Cosmos DB, Redis or the local data directory) did not
answer, so drift baselines, pay-as-you-go guardrails, alert settings, audit
records or human review requests cannot be read. The page shows this instead of
an empty list or zero counts, and nothing is changed or lost by the message.
Only a portal operator can fix it. Portal administrators can open **Tenants and
roles** and read the storage health panel, which lists the cause per backend;
other roles see only that storage is unavailable. See [Storage](STORAGE.md).

### A feature is not set up

The feature needs operator configuration, for example Cosmos DB for admin
activity or an alert webhook. Nothing is wrong with your account. The portal
operator sets it up using [Environment configuration](ENVIRONMENT-VARIABLES.md).

### There is no data yet

The portal read the source successfully and nothing has been recorded, for
example no drift snapshot has been captured yet. This is not an error. Open the
page that creates the data (for example Tenant drift) to record the first one.

## Troubleshooting without broadening access

| Symptom | Action |
| --- | --- |
| Redirect URI mismatch / AADSTS50011 | Match scheme, host, port, path, and Web platform against `AUTH_URL` and `/api/auth/callback/azure-ad`; restart after configuration changes |
| Wrong account/organization | Use the account chooser and inspect the portal's verified account/tenant display; do not change UPN hints to grant access |
| AADSTS65001 / `consentRequired` | Identify the failed **resource audience** and have its administrator review the minimum delegated consent in that organization |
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
- [Power Platform REST reference](https://learn.microsoft.com/rest/api/power-platform/)
- [Microsoft identity platform account types](https://learn.microsoft.com/entra/identity-platform/v2-supported-account-types)
- [App registration redirect URI restrictions](https://learn.microsoft.com/entra/identity-platform/reply-url)
- [Environment configuration](ENVIRONMENT-VARIABLES.md)
- [Portal RBAC](rbac-entra-app-roles.md)
