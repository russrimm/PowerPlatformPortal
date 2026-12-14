# Power Platform API permissions setup

This guide applies to the **standalone Power Platform & Copilot Studio portal**.
Use a dedicated registration and fresh credentials, not another portal's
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
   [reference](REFERENCE.md#local-setup). Keep credential expiration and rotation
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
| Environment telemetry | Azure Resource Manager `https://management.azure.com/.default` (Resource Graph) and Azure Monitor Logs `https://api.loganalytics.io/.default`; optionally the undocumented Power Platform admin analytics service `https://adminanalytics.powerplatform.microsoft.com/.default`; for the drilldown follow-ups, Microsoft Flow Service (flow names), Power Platform API (agent list), and Power Virtual Agents (per-agent setting, undocumented) | Azure Service Management `user_impersonation`, Log Analytics API `Data.Read`, and the user's own Azure RBAC; the admin analytics audience is optional and may not be available to a custom registration; flow names add `Flows.Read.All`, the agent list adds `ResourceQuery.Resources.Read`, and each degrades on its own if missing; see [Environment telemetry](#environment-telemetry) |
| Microsoft Purview data governance | Azure Purview API, application ID `73c2949e-da2d-457a-9607-fcc665198967`, `https://purview.azure.net/.default`; Azure Resource Manager (Resource Graph) only to list classic accounts | Delegated `Purview.DelegatedAccess` on the Azure Purview API, plus the user's own Purview collection and Unified Catalog roles; see [Microsoft Purview](#microsoft-purview) |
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
| List flows, inspect a flow definition, list connectors, list run-only users, read flow names for Environment telemetry | `Flows.Read.All` |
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
there until an administrator assigns **Bot Transcript Viewer**. The
**Environments** page's **Transcripts** list reads the same table, so it reports
the same requirement: instead of "Request failed" or an empty list, its dialog
names the **Bot Transcript Viewer** role, says an administrator of that
environment assigns it, and offers a copyable request. An environment where the
table does not exist shows an empty list, and a Dataverse outage is reported as
an error with a **Try again** button, never as "no transcripts".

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

### Solution analysis (Dataverse tables read)

The solution analysis page (`/power-platform/solutions/analyze`) reads the
tables below with the signed-in user's delegated Dataverse token. It needs the
same tenant-wide `user_impersonation` grant as the rest of Dataverse and no extra
consent. Dataverse applies the user's own security roles to each table, so a role
that cannot read one of them shows that section as **unavailable** in the report,
not as empty. There is no application-user fallback.

| Table or action | Columns read |
| --- | --- |
| `solution`, `publisher` | `solutionid`, `uniquename`, `friendlyname`, `version`, `ismanaged`, `installedon`, `modifiedon`, `createdon`, publisher name and prefix, parent solution |
| `solutioncomponent` | `objectid`, `componenttype` (component counts and IDs) |
| `canvasapp` | `name`, `displayname`, `status`, `appversion`, `createdbyclientversion`, `minclientversion`, `lastpublishtime`, `lastmodifiedtime` |
| `appmodule` | `name`, `uniquename`, `publishedon`, `modifiedon` |
| `workflow` | `name`, `category`, `statecode`, `modifiedon` (no flow definition) |
| `bot` | `name`, `schemaname`, `publishedon`, `modifiedon` |
| `webresource` | `name`, `displayname`, `modifiedon` (never the content) |
| `environmentvariabledefinition` | `schemaname`, `displayname`, `type`, `modifiedon`; `defaultvalue` only for variables that are not the Secret type |
| `environmentvariablevalue` | `value` only for variables that are not the Secret type; for a Secret variable only whether a value row exists |
| `connectionreference` | `connectionreferencelogicalname`, `connectorid`, `statecode`; whether `connectionid` is set (the ID itself is not kept) |
| `RetrieveMissingDependencies` | Missing dependencies for the selected solution |
| `ExportSolutionAsync`, `DownloadSolutionExportData`, `asyncoperation` | Optional package export of an unmanaged solution (`Managed: false`) and its status. Needs a role that Dataverse allows to export; which built-in roles qualify was not verified here |

An installed managed solution cannot be exported, so only the metadata above is
analyzed for it. The optional AI summary needs `AZURE_ENDPOINT` and the Azure
role described for AI features in the environment guide; with neither it reports
"AI is not configured".

### Read-only features added in a parity review (scopes, tables and roles)

These features only read. None needs a new grant on the app registration beyond
what is listed, and none changes a consent or a role. Where a permission below is
missing, the page says what is unavailable and why; it never shows an empty
result. Each Graph call uses the signed-in user's delegated token, and it works
only for the organization the user signed in to.

| Feature | Source | Needs | If it is missing |
| --- | --- | --- | --- |
| License reclamation (`/power-platform/licensing/reclamation`) | Microsoft Graph `GET /subscribedSkus` | `LicenseAssignment.Read.All`, or a higher directory read scope such as `Directory.Read.All` or `Organization.Read.All` | The report says Microsoft Graph denied the license read and names the scopes to review |
| License reclamation | Microsoft Graph `GET /users` filtered by `assignedLicenses`, selecting `licenseAssignmentStates` | `User.Read.All` | Same as above |
| License reclamation, last sign-in column | Microsoft Graph `signInActivity` on `/users` | `AuditLog.Read.All` and a Microsoft Entra ID P1 or P2 license | The sign-in column and the no-recent-sign-in rule switch off and the page says why; the rest of the report still loads |
| License reclamation, group names | Microsoft Graph `POST /directoryObjects/getByIds` (groups) | A directory read scope | Group IDs are shown without names |
| Flow owner names on the Usage page | Power Platform inventory (`PowerPlatformResources`) for each flow's owner ID, then Microsoft Graph `POST /directoryObjects/getByIds` (users and service principals) | `ResourceQuery.Resources.Read`, and a directory read scope such as `Directory.Read.All` | The Flow owner column says the lookup failed or that Graph consent is missing; owner IDs stay visible |
| Flow migration readiness (`/power-platform/flows/migration-readiness`) | Flow admin API flow lists and flow detail, Dataverse `solutioncomponent` (component type 29) and `solution`, and the target environment's data policies | `Flows.Read.All`, Dataverse `user_impersonation` with a role that can read solutions in the source environment, and the data policy reads the DLP impact page uses | The flow list or the target policies show as unavailable; flows are then `unknown`, not `ready` |
| Copilot harness upgrade readiness (agent page) | Dataverse `bot` and `botcomponent` for one agent | Dataverse `user_impersonation` and a role that can read agent components (for example **Bot Author**) | The card says the components could not be read |
| Agent conversation analytics, user prompt report, Environments agent panel | Dataverse `conversationtranscript` (paged, active rows, on the conversation start time) and `asyncoperation` (the recurring transcript bulk delete job, for retention text) | The **Bot Transcript Viewer** role, as described under [Conversation transcript access](#conversation-transcript-access) | The role is named; retention text is omitted when the job cannot be read |
| Environment variables page | Dataverse `environmentvariabledefinition` and `environmentvariablevalue` | A role that can read them, such as **System Customizer** | A fixed message names the missing role. The default value and value rows of a Secret variable are never requested |
| Copilot Credit allocation panel | Power Platform API `licensing/allocationsV2` (the environment's own allocations, availability and reserved credits, each read with an entitlement filter) | `Licensing.Allocations.Read` | The panel shows **Not reported** for a value it could not read |
| Billing plans list | Power Platform API `licensing/billingPolicies`, following continuation links on that host only | `Licensing.BillingPolicies.Read` | A notice says the list may be incomplete |
| Environment list used by Dataverse pages | BAP admin environments with `$expand=properties.linkedEnvironmentMetadata`, paged | PowerApps Service `user_impersonation` and a Power Platform administrator role | A fixed state names consent, permission, throttling or an outage |
| Dataverse storage causes (Top causes tab of the consumption view on `/power-platform/dataverse-storage`) | The table list the view already loads from `GET /api/power-platform/dataverse/table-storage`; grouping runs in the browser | Nothing beyond what the **All tables** tab already needs | The tab shows the same unavailable state as the table list, with a retry |

Every state above is explained through the same states described in
[When something is unavailable to you](#when-something-is-unavailable-to-you).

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
- Optional, for the drilldown follow-ups (each degrades on its own and the page
  says which is missing):
  - **Microsoft Flow Service**: delegated `Flows.Read.All`, so flow names can be
    shown next to flow IDs (the same grant the Flows pages use; see
    [Microsoft Flow Service consent](#microsoft-flow-service-consent)). Without
    it the table keeps the flow ID and says "Needs administrator consent".
  - **Power Platform API**: delegated `ResourceQuery.Resources.Read`, so the
    agents of an environment can be listed for per-agent connection discovery.
  - **Power Virtual Agents** (application ID
    `96ff4394-9197-43aa-b393-6a41652e21f8`): the undocumented per-agent
    Application Insights setting, the same audience the Copilot Studio pages use.
    It can be restricted or not offered for your registration; see
    [Restricted or undiscoverable permissions](#restricted-or-undiscoverable-permissions).
    Do not create ad hoc grants for it.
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

**Who can see what in the follow-ups.** Flow names use the Power Automate admin
endpoint, which needs an administrator who can read the environment's flows. An
account that is refused there falls back to flows it owns or that are shared with
it, so a flow owned by someone else shows "Not available to you (no access, or it
was deleted)": for a non-administrator Power Automate answers an unknown flow and an
unshared one the same way, so the page cannot tell them apart. "Not found (it may
have been deleted)" appears only when the admin endpoint itself reports the flow
missing. The agent list
comes from the Power Platform inventory, an administrator view, and each agent's
own setting needs Copilot Studio to show it to your account (an agent you cannot
open reports "Setting not shown to you"). Matching a setting to a resource needs
Azure Reader access to that resource's subscription; a resource you cannot see is
reported as "Resource not identified", never as "no connection".

**Not covered.** Canvas app connection strings; any agent setting other than which
resource an agent reports to; sensitive-logging switches on an agent; flows that
Power Automate does not return to your account; agents beyond the first 50 in an
environment; connection strings that name a resource in another tenant; and
telemetry an agent writes itself, which the environment-level queries do not read.
The portal never sends a connection string or instrumentation key to the browser
and never writes any agent or environment setting.

### Microsoft Purview

The Microsoft Purview page (Governance) reads the Purview **data governance** REST
APIs with your own delegated token: the classic Data Map and scanning planes, and
the Unified Catalog. It is read-only, stores nothing, and has no app-only path.
Everything it shows is limited by **your** Purview roles, so most gaps are role
assignments in Purview, not consent. All steps below are **not executed** by this
repository; replace every placeholder.

> **Retirement notice.** Microsoft is consolidating Purview data governance
> (classic Data Map and Unified Catalog) in Microsoft Fabric. New data governance
> accounts can no longer be created, and existing capabilities stay in maintenance
> mode through November 12, 2027. Purview data security and compliance capabilities
> are not affected, and this page does not read them. See the
> [retirement announcement](https://aka.ms/DG-Deprecation) and the
> [API authentication tutorial](https://learn.microsoft.com/purview/data-gov-api-rest-data-plane).

**1. Delegated consent (an Entra administrator, once per organization).** The
audience is the first-party **Azure Purview** application (application ID
`73c2949e-da2d-457a-9607-fcc665198967`, identifier URI `https://purview.azure.net`);
the portal requests `https://purview.azure.net/.default`. The delegated permission
that application publishes in a verified tenant is **`Purview.DelegatedAccess`**
("Purview Delegated API Access", user-consentable by default). Microsoft's REST
reference lists only the `.default` scope, so the permission name comes from the
service principal, not from the reference; if your tenant publishes a different
name, grant the one delegated permission it offers. Without consent the page
shows "Administrator consent required" and no section loads.

Entra allows an app registration at most 10 external APIs. If a slot is free, add
**Azure Purview** under **API permissions** > **APIs my organization uses** >
**Delegated permissions** and grant admin consent. If not, create a tenant-wide
delegated grant instead, as for [Work IQ](#delegated-resource-inventory):

```powershell
# NOT EXECUTED. Object IDs are placeholders; read them with the first two commands.
az ad sp show --id "<portal-application-id>" --query id -o tsv
az ad sp show --id 73c2949e-da2d-457a-9607-fcc665198967 --query id -o tsv   # if missing: az ad sp create --id 73c2949e-da2d-457a-9607-fcc665198967
az rest --method post --url "https://graph.microsoft.com/v1.0/oauth2PermissionGrants" `
  --body '{"clientId":"<portal-service-principal-object-id>","consentType":"AllPrincipals","resourceId":"<azure-purview-service-principal-object-id>","scope":"Purview.DelegatedAccess"}'
```

Listing classic accounts uses the already-required Azure Service Management
`user_impersonation` (Azure Resource Graph) and needs **Reader** on a subscription
that holds the account. If that is missing the page says so and still works
through the tenant endpoint or an account you name.

**2. Purview roles (a Purview administrator, per person).** Consent does not grant
data access. Roles are assigned in Purview, never by this portal:
[Data Map roles](https://learn.microsoft.com/purview/data-map-collections-manage-classic#add-roles-and-restrict-access-through-collections)
on collections, and [Unified Catalog roles](https://learn.microsoft.com/purview/data-governance-roles-permissions)
on governance domains. The Microsoft docs name the role for the API family; the
page repeats it next to every section that Purview refuses.

| Page sections | Role Microsoft documents |
| --- | --- |
| Collections, collection role assignments | Collection Admin (the REST tutorial's role for the account and metadata-policy planes) |
| Data sources, scans, scan configuration | Data Source Administrator |
| Asset estate, asset search, lineage, glossary, type definitions | Data Reader or Data Curator on the collections that hold the assets |
| DevOps policies | Policy Author |
| Workflows, data shares | Not documented for reads; shown only if the account allows it |
| Governance domains, data products, terms, critical data elements, objectives, catalog assets | Global Catalog Reader (published items); Data Steward or Data Product Owner also see drafts; Local Catalog Reader only within its domain |
| Data access policies | Data Steward, Data Product Owner, or Governance Domain Owner |
| Data estate health | Data Health Owner or Data Governance Administrator (not documented for reads) |

**Account endpoints.** Data Map sections follow the selected account:
`https://{accountName}.purview.azure.com` (classic accounts) or the tenant
endpoint `https://api.purview-service.microsoft.com`, which also serves every
Unified Catalog API. A host that is not one of those two forms is rejected before
any request, and the account name you type is rebuilt into a host by the server.

**What the page shows for each section.**

| Status | Meaning |
| --- | --- |
| Available / Available, none found | Purview answered. "None found" is not proof that nothing exists: items your role cannot see are not counted. |
| No access | Purview returned HTTP 401 or 403 for the call. Names the role above. An upstream 401 never triggers portal sign-in. |
| Not provisioned | HTTP 404, or the account host does not resolve. The account, or the Unified Catalog service, is not there for this tenant. |
| Unavailable | Timeout, throttling (429), 5xx, an unexpected redirect, or a response the page cannot read. Retry; for preview APIs the shape may have changed. |

**API inventory.** Versions are the `api-version` the code sends. "Preview" means
Microsoft labels that version preview. Source: the
[Purview REST reference](https://learn.microsoft.com/rest/api/purview/) and its
Swagger specifications.

| Surface | Version | Maturity | Built | Notes |
| --- | --- | --- | --- | --- |
| Account data plane: collections (`/account/collections`) | 2019-11-01-preview | Preview | Yes | Listed with `$skipToken` paging; `nextLink` is never followed. |
| Account data plane: account properties, access keys, resource set rules | 2019-11-01-preview | Preview | No | Properties duplicate the Azure listing; access keys are secrets and are never read; rules are low-level tuning. |
| Scanning: data sources, scans (with last run), custom rulesets, classification rules, integration runtimes, key vault connections, credentials (`/scan/...`) | 2023-09-01 | GA | Yes | Names and kinds only. Credential and key vault properties, integration runtime auth keys, and secrets are never copied. Scans are read per data source (first 25). |
| Scanning: run history, triggers, filters, managed VNets and private endpoints, system rulesets, run or cancel | 2023-09-01 | GA | No | Run history is summarized by each scan's last run; the rest is per-scan detail, a static catalog, or a write. |
| Data Map: search (`POST /datamap/api/search/query`) | 2023-09-01 | GA | Yes | A documented read-only POST. Facets for counts, plus a search with validated filters and paging. |
| Data Map: type definitions headers, glossary, lineage | 2023-09-01 | GA | Yes | Lineage depth is capped at 5 hops and 200 nodes. |
| Data Map: entity, relationship, suggest, auto complete, bulk and write operations | 2023-09-01 | GA | No | Search results and lineage already carry the displayed fields; suggest and auto complete are typeahead. |
| Data Map: navigate, audit query, entity operations monitor | 2023-10-01 and 2024-03-01 previews | Preview | No | Per-asset history and a browse tree, not an estate overview. |
| Metadata policy data plane: metadata policies (`/policyStore/metadataPolicies`) | 2021-07-01-preview | Preview | Yes | Role assignments counted per collection; principal IDs are never copied. |
| DevOps policy data plane: policy list | 2022-11-01-preview | Preview | Yes | Names and descriptions. |
| Workflow data plane: workflows | 2023-10-01-preview | Preview | Yes | Workflow runs, tasks, approvals, and user requests are per-person queues and are not listed. |
| Share data plane: sent shares, detached received shares | 2023-02-15-preview | Preview | Yes | Shapes were not verifiable on non-empty data. Attached received shares are tracked per collection and skipped. |
| PDS data plane (policy elements, events, data source preferences) | 2023-01-01 | Not labeled | No | Policy sync used by data sources, scoped per resource. |
| Unified Catalog: governance domains, data products (with data quality score), terms, critical data elements, objectives, policies, data assets | 2026-03-20-preview | Preview (public) | Yes | Always on the tenant endpoint. Only features that are GA in Unified Catalog are covered. Lists are capped at 200 items. |
| Unified Catalog: data columns, key results, relationships, facets, counts, queries, writes | 2026-03-20-preview | Preview | No | Per-item detail or aggregation the list views already cover. |
| Data Estate Health: controls and assessments | 2024-02-01-preview | Preview | Yes | Scores are on the control records; the scores query needs control IDs and is skipped. |
| Data Quality (rules, snapshots, runs, alerts) | 2026-01-12-preview | Preview | No | Reached through domain, data product, and asset IDs, so an overview would need an unbounded fan-out. The data product score is shown instead. |
| Data Access (subscriptions, policy sets, workflows) | 2023-10-01-preview | Preview | No | Per-requester subscription records and per-object policy sets. |
| Resource Manager (`Microsoft.Purview/accounts`) | 2021-12-01 | GA | Partly | Accounts are listed through Azure Resource Graph. Default account, features, usages, private endpoints, and Kafka configuration are skipped. |
| Information Protection, Compliance Manager, audit | n/a | n/a | No | Not part of the Purview REST reference. The Compliance Manager audience in `scopeMap.ts` is a different API and is not used here. |

**Verified, and not.** Read-only probes in a development tenant with an
administrator's delegated token returned HTTP 200 for the classic account planes
(collections, scanning, search, type definitions, glossary, metadata policies,
workflows, shares) and for Data Map search and collections on the tenant
endpoint, and HTTP 403 with code `Unauthorized` ("Not authorized to access
account") for every Unified Catalog and Data Estate Health call from a user with
no Unified Catalog role. That account holds no sources, scans, or assets, so the
parsers for sources, scans, assets, lineage, glossary terms, shares, and every
Unified Catalog list follow the published schemas and the unit-test fixtures but
have not run against live records. Preview shapes can change without notice.

**Safety.** All calls are GET, plus the documented read-only search POST (which
requires CSRF). Results are capped with visible truncation notices, calls have a
25-second timeout and bounded concurrency, answers are cached per user for five
minutes (a transient outage is never cached, and Refresh bypasses the cache), and
free text from Purview is stripped of markup and truncated. Only status codes and
short error codes are logged, never tokens or response bodies.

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
contracts described in [the reference](REFERENCE.md#copilot-credit-reporting).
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
| Environment role needed | [Your Dataverse security role does not include it](#your-dataverse-security-role-does-not-include-it) | An administrator of that environment |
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
role, or the Portal Admin app role. For example, a Portal Viewer sees the Admin
activity check listed under **1 check unavailable: why?** on the home page with
**Your portal role does not include this**, because that check needs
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

### Your Dataverse security role does not include it

Dataverse accepted your sign-in but refused the read, because your account lacks
a security role or privilege in that one environment. Portal roles and Entra
consent do not change this. Reading conversation transcripts needs the **Bot
Transcript Viewer** security role there; see
[Conversation transcript access](#conversation-transcript-access). An
administrator of that environment assigns the role under **Power Platform admin
center** > **Environments** > the environment > **Settings** > **Users +
permissions** > **Users**. **Copy a request for your admin** prepares the text.
Then reload the page.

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
- [Microsoft Purview REST reference](https://learn.microsoft.com/rest/api/purview/) and [Purview API authentication](https://learn.microsoft.com/purview/data-gov-api-rest-data-plane)
- [Microsoft identity platform account types](https://learn.microsoft.com/entra/identity-platform/v2-supported-account-types)
- [App registration redirect URI restrictions](https://learn.microsoft.com/entra/identity-platform/reply-url)
- [Environment configuration](ENVIRONMENT-VARIABLES.md)
- [Portal RBAC](rbac-entra-app-roles.md)
