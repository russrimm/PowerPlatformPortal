# Live acceptance checklist

This is the operator checklist for turning the portal's live integrations from
"configured" into "verified". It pairs with **Setup verification**, a read-only
page that checks what can be checked automatically, so you spend your time on the
steps only a person can do.

> **Nothing here has been run against a live tenant by the automation that wrote
> it.** That automation has no tenant credentials. Every test in this repository,
> including the tests for Setup verification, uses fixtures. A box you have not
> ticked is **unverified**, whatever the code or another document says. If a
> document elsewhere says something was checked live, treat that as a claim to
> re-verify here, not as evidence.

**Contents:** [How to use this checklist](#how-to-use-this-checklist) ·
[Run Setup verification first](#run-setup-verification-first) ·
[Integration inventory](#integration-inventory) ·
[Sign-in, account switching and tenant persistence](#sign-in-account-switching-and-tenant-persistence) ·
[Environments, inventory, agents, reports and exports](#environments-inventory-agents-reports-and-exports) ·
[Apps, flows and Dataverse](#apps-flows-and-dataverse) ·
[Copilot credit reports](#copilot-credit-reports) ·
[Settings, approvals, callbacks and alerts](#settings-approvals-callbacks-and-alerts) ·
[Governance and provider writes](#governance-and-provider-writes) ·
[Assistant inference](#assistant-inference) ·
[Managed Apps](#managed-apps) ·
[Storage restart durability (Redis and Cosmos DB)](#storage-restart-durability-redis-and-cosmos-db) ·
[Environment telemetry](#environment-telemetry) ·
[Microsoft Purview](#microsoft-purview) ·
[Sign-off](#sign-off)

## How to use this checklist

1. **Pick the people and the tenant.** You need one person who holds the
   **Portal Admin** role (see [Portal RBAC](rbac-entra-app-roles.md)) and, for the
   Microsoft services, an account with the Entra and provider roles each section
   names. Use a tenant you are allowed to test in. Use a **disposable**
   environment for every write.
2. **Configure first.** Complete [the app registration and consent](power-platform-api-permissions.md)
   and the [environment settings](ENVIRONMENT-VARIABLES.md). Do not grant consent
   or roles just to make a test pass: a missing grant is a finding, and the portal
   never grants one for you.
3. **Run [Setup verification](#run-setup-verification-first)** and fix what it
   reports. Copy its summary into the [Sign-off](#sign-off) table.
4. **Work through the sections in order.** Each has prerequisites, exact steps,
   the expected result, how it maps to Setup verification, common failure causes
   and a results table. Tick a row only when you saw the expected result with your
   own eyes.
5. **Record results without secrets.** Write Pass, Fail or Blocked, the date and
   who did it. Never paste tokens, tenant or object IDs, user names, connection
   strings or screenshots that show them. Setup verification's summary is already
   safe to paste.

Each step has a **risk class**:

| Risk class | Meaning | Rule |
| --- | --- | --- |
| **Read-only** | Reads data; changes nothing | Safe in any tenant you may read |
| **Async job** | Starts a job that runs for minutes (a credit report, an app generation) | Run once; reuse the result; never loop |
| **Write** | Changes configuration, data or a provider setting | **Only in an approved, disposable environment**, and undo it afterwards |

## Run Setup verification first

**Risk:** read-only. **Who:** a Portal Admin (`rbac.manage`).

1. Sign in as the administrator. Open **Tenants & roles** and choose **Setup
   verification**, or go to `/multi-tenant/admin/setup-verification`.
2. Choose **Run verification**. It runs the automated checks in at most 45
   seconds. One run at a time per portal process, and one run per administrator
   and tenant every 15 seconds.
3. Read the **Result** line, then each row. A row that needs action has **What to
   do**: who can fix it (you, your portal administrator, your Entra administrator
   or your portal operator) and the next action. Fix it, then choose **Run again**.
4. Choose **Copy summary** and paste it into the [Sign-off](#sign-off) table. The
   summary holds no token, tenant or object ID, user name, host name or setting
   value.

| Status | Meaning |
| --- | --- |
| **Passed** | The read-only check succeeded just now, for you |
| **Passed, partial** | It succeeded but did not cover everything the feature needs (a sampled environment, a token-only check, a recommended permission that is not granted). Not full success |
| **Needs consent** | An Entra administrator has not approved the portal for that service or scope. Signing in again does not help |
| **Needs MFA** | Microsoft needs an interactive step (MFA or a Conditional Access check) for that service. Sign in again and finish it |
| **Needs role** | The service refused this account (HTTP 403), the report API's administrator role is missing, or a storage identity lacks a data-plane role |
| **Unavailable** | A timeout, throttling, a service error, an expired session, a token for the wrong organization or an unsupported tenant selection. Never shown as success or as empty data |
| **Not configured** | No setting selects the feature, or the settings are incomplete |
| **Not run** | A manual step this page lists but never runs, or a check that did not start (a dependency failed, or the run reached its time limit) |

What each automated check does. Every call is a `GET`, except one documented
read-only Resource Query (a top-1 `POST`). No probe calls any other mutating
method, submits a credit report, writes a setting or grants consent.

| Check (id) | Requirement | What it does |
| --- | --- | --- |
| `sign-in` | Core | Checks the session, the verified organization, that the selected tenant is the organization you signed in to, and which tokens exist (yes or no only) |
| `config-auth` | Core | Checks `AUTH_URL`, `AUTH_SECRET` and the client ID and secret are set (presence only) |
| `graph` | Core | Graph token, checks it was issued for your organization, reads `GET /me` (id only) |
| `power-apps-bap` | Core | PowerApps Service token and `GET` of the admin environment list through BAP; keeps one environment for later checks |
| `power-platform-api` | Core | Power Platform API token, lists its granular scopes, one top-1 Resource Query |
| `arm` | Feature | Azure Resource Manager token (where interactive MFA appears) and `GET /subscriptions` (status only) |
| `pva` | Optional | Power Virtual Agents token only; no call |
| `flow-service` | Feature | Flow Service token, `Flows.Read.All` and `Flows.Manage.All`, and at most one flow in the sampled environment |
| `dataverse` | Feature | Dataverse token for the sampled environment and `WhoAmI` |
| `credit-readiness` | Feature | Reuses the Power Platform API token and checks it carries an administrator role the report API accepts. Never submits, polls or downloads a report |
| `config-human-review` | Feature | `PORTAL360_HITL_CONNECTOR_SECRET` is set (presence only) |
| `config-alerts` | Optional | `PORTAL360_ALERT_WEBHOOK_URL` and `PORTAL360_CRON_SECRET` are set (presence only); nothing is sent |
| `config-assistant` | Optional | `AZURE_ENDPOINT` and `AZURE_AI_DEPLOYMENT` are both set (presence only) |
| `config-managed-apps` | Optional | The Managed Apps worker and generation settings are set (presence only) |
| `storage-redis`, `storage-cosmos`, `storage-app-data`, `storage-history` | Feature (history: optional) | The [storage health](STORAGE.md#checking-readiness) classifier for each backend |
| `storage-runtime` | Feature | Whether this process fell back to memory or failed a write since it started |
| `app-insights` | Optional | Azure Monitor Logs token and `Data.Read`; no query |
| `purview` | Optional | Azure Purview token and `Purview.DelegatedAccess`; no call |

**Safety properties** (each has a test):

- `GET /api/admin/setup-verification` returns the fixed catalog and runs nothing.
  `POST` runs the checks. Signed-out callers get `401` and any role without
  `rbac.manage` gets `403`, both before a token is requested. `POST` also needs
  the CSRF token and a same-origin request (a `403` with a `reason` such as
  `origin-mismatch` means `AUTH_URL` does not match the address in your browser),
  a tenant you are authorized for, a free run slot (`429`, `run_in_progress`) and
  15 seconds since your last run (`429`, `too_soon`).
- Tokens are your own delegated tokens from the shared helpers. There is no
  app-only path. A selected secondary tenant is never checked with your
  organization's tokens: its delegated checks fail with an explicit "different
  tenant selected" result.
- Every request is checked against an allowlist of host, method, path and query
  before it is sent. Redirects are never followed.
- The response and the copied summary carry statuses, closed reason codes and
  fixed observations only. The shared token helpers write their own server log
  lines, as they do for every page; Setup verification adds none that carry a
  Microsoft error.

**What a run cannot prove:** a pass is for you, in your organization, just now. It
does not prove the manual steps below, other accounts, other roles or other
environments. Flow and Dataverse checks sample one environment. Credit reports are
never submitted. Writes, approvals, callbacks, assistant inference and the Managed
Apps worker are manual.

## Integration inventory

Derived from the routes, token helpers and settings in this repository (the
catalog in `src/lib/setupVerification/catalog.ts`, which a test checks against the
files). "Sign-in" means any signed-in user; Microsoft and the user's own roles are
the final authority.

**Access: portal permission, Entra resource and consent, MFA**

| Feature area | Portal permission | Entra resources and consent | MFA |
| --- | --- | --- | --- |
| Sign-in, accounts and tenants | Sign-in; `rbac.manage` for tenant registration and role overrides | Microsoft Graph, delegated `User.Read` plus `openid`, `profile`, `email` and `offline_access` at sign-in. Tenant admission and per-tenant roles are portal configuration, not consent | Per Conditional Access at sign-in |
| Environments, inventory and agents | Sign-in for reads; `portal.write` for environment and agent changes | PowerApps Service `user_impersonation`; Power Platform API `ResourceQuery.Resources.Read` and related read scopes; Azure Service Management `user_impersonation` for ARM-backed reports; Power Virtual Agents (optional, provider-approved); Dataverse | ARM-backed reports (M365 agent flows) can require interactive MFA (`AADSTS50076`, `S2S33107`) |
| Data policies, connectors and impact analysis | Sign-in for policies and connectors; `portal.read` for impact analysis | PowerApps Service `user_impersonation` and the Power Platform API read scopes. The portal reads data policies; it does not create them | Not expected |
| Apps, flows and Dataverse | Sign-in for reads; `portal.write` for flow and Dataverse changes | Flow Service `Flows.Read.All` (`Flows.Manage.All` only to delete or share); Dataverse `user_impersonation`, granted once per organization; Dataverse security roles are separate and per environment | Not expected |
| Copilot credit reports and pay-as-you-go guardrails | `reports.view` to submit, poll and download; `portal.write` for guardrail changes | Power Platform API `.default` and an authorized delegated Global, Power Platform or Dynamics 365 administrator; service principals are not supported; Azure Service Management for spend | Pay-as-you-go spend reads use ARM and can require MFA |
| Settings, approvals, callbacks and alerts | `portal.read` for settings and the review queue; `portal.write` to respond, change alerts and freeze windows | None. The human review connector and scheduled runs authenticate with shared secrets | Not applicable |
| Admin activity, tenant drift and posture | `audit.view` for admin activity; `portal.read` to read drift and posture; `portal.write` to approve a baseline | The same read scopes as environments and licensing | Not expected |
| Governance and provider writes | `portal.write`; `rbac.manage` to create an application user | Write-capable delegated scopes (for example `EnvironmentManagement.Settings.ReadWrite`, `Licensing.BillingPolicies.ReadWrite`, `Flows.Manage.All`) plus the provider role | Possible |
| Portal assistant | Sign-in; write tools need `portal.write` and explicit approval | Delegated inference access plus an Azure RBAC inference role; tool calls use your own Power Platform and Dataverse tokens | Not expected |
| Managed Apps | `portal.write` | Inference access for generation; the worker has its own sign-in and enrollment | Not applicable |
| Storage durability and health | `rbac.manage` | None. Redis and Cosmos DB use the runtime identity; Cosmos DB needs the Data Contributor data-plane role | Not applicable |
| Setup verification | `rbac.manage` | Uses your own delegated tokens for the services above. It grants no consent and changes no role | Can surface the MFA that Azure Resource Manager requires |
| Environment telemetry (Application Insights) | `portal.read` | Azure Monitor Logs `Data.Read`, Azure Service Management `user_impersonation`, PowerApps Service `user_impersonation`; the admin analytics audience is optional | ARM can require MFA |
| Microsoft Purview | `portal.read` | Azure Purview `Purview.DelegatedAccess` plus your own Purview roles; Azure Service Management `user_impersonation` lists classic accounts | ARM can require MFA |

**Operations: pages, routes, settings, store, risk**

| Feature area | Pages and API routes | Settings | Backing store | Risk |
| --- | --- | --- | --- | --- |
| Sign-in, accounts and tenants | `/`, `/profile`, `/multi-tenant/admin`; `/api/auth/[...nextauth]`, `/api/auth/check`, `/api/graph/me`, `/api/multi-tenant/active-tenant`, `/api/multi-tenant/tenants`, `/api/multi-tenant/roles` | `AUTH_URL`, `AUTH_SECRET`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AUTH_SIGNIN_TENANT_ID`, `AUTH_COOKIE_NAMESPACE`, `RBAC_DEFAULT_ROLE` | Sessions: Redis, else process memory. Tenants and roles: `App_Data` files (single writer) | Read-only; write for tenant and role changes |
| Environments, inventory and agents | `/power-platform`, `/power-platform/environments`, `/power-platform/inventory-reports`, `/power-platform/copilot-studio`; `/api/power-platform/environments`, `/api/power-platform/inventory`, `/api/power-platform/inventory-query`, `/api/power-platform/inventory-reports/[reportId]`, `/api/power-platform/copilot-studio/agents` | None beyond sign-in | Response cache (memory, Redis when available); nothing persisted | Read-only; write for environment and agent changes |
| Data policies, connectors and impact analysis | `/power-platform/dlp-policies`, `/power-platform/dlp-impact`, `/power-platform/connectors`; `/api/power-platform/dlp-policies`, `/api/power-platform/dlp-impact`, `/api/power-platform/connectors` | None beyond sign-in | Nothing persisted | Read-only |
| Apps, flows and Dataverse | `/power-platform/flows`, `/power-platform/apps`, `/power-platform/dataverse-admin`, `/power-platform/dataverse-analytics`, `/power-platform/dataverse-storage`; `/api/power-platform/flows`, `/api/power-platform/flows-legacy`, `/api/power-platform/flow-runs`, `/api/power-platform/apps`, `/api/power-platform/dataverse/whoami`, `/api/power-platform/dataverse/query` | `DATAVERSE_TENANT_ID`, `DATAVERSE_CLIENT_ID`, `DATAVERSE_CLIENT_SECRET` (optional application identity, never a fallback for a signed-in user) | Nothing persisted | Read-only; write for flow and Dataverse changes |
| Copilot credit reports and pay-as-you-go guardrails | `/power-platform/copilot-studio/credit-governance`, `/power-platform/licensing/payg-guardrails`; `/api/power-platform/copilot-studio/licensing-reports`, `/api/power-platform/licensing/copilot-credits`, `/api/power-platform/licensing/payg-guardrails` | `COSMOS_DB_ENDPOINT`, `COSMOS_DB_PAYG_GUARDRAILS_CONTAINER_ID` | Guardrails and credit imports: Cosmos DB, else `App_Data` JSON | **Async job** (report); write (import, guardrails) |
| Settings, approvals, callbacks and alerts | `/power-platform/governance/human-review`, `/power-platform/governance/alerts`, `/power-platform/governance/admin-activity`; `/api/user-settings`, `/api/hitl/requests`, `/api/hitl/requests/$subscriptions`, `/api/power-platform/alerts`, `/api/power-platform/alerts/test`, `/api/power-platform/alerts/run`, `/api/power-platform/admin-activity/freeze-windows` | `COSMOS_DB_ENDPOINT`, `REDIS_URL`, `PORTAL360_HITL_CONNECTOR_SECRET`, `PORTAL360_CRON_SECRET`, `PORTAL360_ALERT_WEBHOOK_URL`, `PORTAL360_ALERT_WEBHOOK_FORMAT`, `PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS`, `CHANGE_FREEZE_WINDOWS_JSON` | Settings and audit: Cosmos DB. Review requests: Redis. Alert settings: Cosmos DB, else `App_Data`. Freeze windows: Cosmos DB, else memory | **Write** |
| Admin activity, tenant drift and posture | `/power-platform/governance/admin-activity`, `/power-platform/tenant-drift`; `/api/power-platform/admin-activity`, `/api/power-platform/posture`, `/api/power-platform/tenant-drift`, `/api/power-platform/tenant-drift/baseline`, `/api/power-platform/storage-history` | `COSMOS_DB_ENDPOINT`, `PORTAL_STORAGE_HISTORY_DIR` | Drift, alert and audit data: Cosmos DB, else `App_Data` JSON. Storage history: files | Read-only; write to approve a baseline |
| Governance and provider writes | `/power-platform/tenant-settings`, `/power-platform/role-assignments`, `/power-platform/governance/environment-policies`, `/power-platform/governance/rule-based-policies`, `/power-platform/governance/advanced-connector-policies`, `/power-platform/licensing/billing-policies`; `/api/power-platform/tenant-settings`, `/api/power-platform/environment-management-settings`, `/api/power-platform/governance/rule-based-policies`, `/api/power-platform/role-assignments`, `/api/power-platform/flows/delete`, `/api/power-platform/flows/share`, `/api/power-platform/licensing/billing-policies` | None beyond sign-in | Audit trail: Cosmos DB, best effort | **Write** |
| Portal assistant | `/api/chat` | `AZURE_ENDPOINT`, `AZURE_AI_DEPLOYMENT` | Nothing persisted | **Write** (billable inference; Dataverse writes after approval) |
| Managed Apps | `/power-platform/managed-apps`; `/api/managed-apps`, `/api/managed-apps/config`, `/api/managed-apps/[id]`, `/api/managed-apps/[id]/deploy` | `MANAGED_APPS_AI_ENDPOINT`, `MANAGED_APPS_AI_MODEL`, `MANAGED_APPS_WORKER_URL`, `MANAGED_APPS_WORKER_SECRET`, `MANAGED_APPS_TENANT_ID`, `MANAGED_APPS_USER_ID`, `MANAGED_APPS_ENVIRONMENT_ID`, `MANAGED_APPS_PLAYER_ORIGIN` | See [managed-apps.md](managed-apps.md) | **Async job**; write |
| Storage durability and health | `/multi-tenant/admin`; `/api/admin/storage-health` | `REDIS_URL`, `AZURE_REDIS_CONNECTION_STRING`, `AZURE_REDIS_HOST`, `AZURE_REDIS_USE_ENTRA_ID`, `COSMOS_DB_ENDPOINT`, `COSMOS_DB_DATABASE_ID`, `PORTAL_STORAGE_HISTORY_DIR`, `PORTAL360_REQUIRE_REDIS`, `PORTAL360_REQUIRE_COSMOS`, `PORTAL360_STORAGE_HEALTH_INTERVAL_MIN` | Redis, Cosmos DB, `App_Data` files, the storage history directory | Read-only (one canary key and one canary file) |
| Setup verification | `/multi-tenant/admin/setup-verification`; `/api/admin/setup-verification` | None | Nothing stored | Read-only (tokens and allowlisted `GET` requests, plus one read-only Resource Query) |
| Environment telemetry (Application Insights) | `/power-platform/environment-telemetry`; `/api/power-platform/environment-telemetry/overview`, `/api/power-platform/environment-telemetry/drilldown`, `/api/power-platform/environment-telemetry/destinations` | None | Nothing stored | Read-only |
| Microsoft Purview | `/power-platform/purview`; `/api/power-platform/purview/accounts`, `/api/power-platform/purview/lineage`, `/api/power-platform/purview/search`, `/api/power-platform/purview/section` | None | Nothing stored | Read-only (one documented read-only search `POST`) |

## Sign-in, account switching and tenant persistence

**Risk:** read-only (the optional tenant registration is a small portal-local
write; remove it afterwards). **Setup verification:** `sign-in`, `config-auth`,
`graph`.

**Prerequisites**

- A dedicated Entra web app registration that supports organizational accounts,
  with the redirect URI `{AUTH_URL}/api/auth/callback/azure-ad`
  ([setup](power-platform-api-permissions.md#register-the-web-application)).
- `AUTH_URL`, `AUTH_SECRET`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` set; the
  portal restarted after any change.
- Two work accounts, ideally in different organizations, to test switching. A
  second tenant you control is needed only for the optional admission step.

**Steps**

1. In a fresh browser profile, open the portal at exactly `AUTH_URL`. Expect a
   redirect to the Microsoft account chooser (the default authority is
   `organizations`).
2. Sign in with the first work account. Expect to land on the home page, signed in.
3. Open `/profile`. Expect the **Account** and **Organization** cards to be filled
   in from Microsoft Graph for the account you signed in with.
4. In a private window, open `/api/auth/check` signed out. Expect only
   `{ ok: true, timestamp }`: liveness, with nothing about storage.
5. **Account switching:** sign out from the account menu, then sign in again and
   choose the second account in the chooser. Expect the signed-in organization
   and any tenant-scoped data to change, and the first account's tenant selection
   not to carry over (saved selections are scoped to the verified organization and
   account).
6. **Refresh:** keep the portal open past the lifetime of an access token
   (Microsoft sets it, typically about an hour), then open a page that reads
   Microsoft data. Expect it to load without a sign-in prompt. If you are
   prompted, **Sign in again** returns you to the same page.
7. **Tenant persistence:** if you have more than one tenant, choose one in the
   tenant switcher, reload, then restart the portal process. Expect the selection
   to persist (a cookie holds only a tenant ID, for 30 days) and not to appear for
   a different account in the same browser.
8. **Admission (optional, a second tenant you control):** as a Portal Admin,
   register it under **Tenants & roles**, then switch to it. Expect pages that need
   delegated inventory to fail **explicitly** for it, never to show the home
   tenant's data. Remove the registration afterwards.
9. Run Setup verification. Expect `sign-in` and `graph` to pass with the first
   account selected, and `sign-in` to report the "different tenant selected" result
   when the secondary tenant is selected.

**Expected result:** the verified organization is the one you chose at sign-in;
switching accounts does not mix identities; the secondary tenant is never read
with the home tenant's tokens.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| `AADSTS50011` redirect mismatch | The registered Web redirect URI differs from `AUTH_URL` | Match scheme, host, port and path, then restart |
| `config-auth` is Not configured | A sign-in setting is missing or blank | Set it (see [ENVIRONMENT-VARIABLES.md](ENVIRONMENT-VARIABLES.md)) and restart |
| Setup verification returns `403` with `reason` `origin-mismatch` | The browser address is not the `AUTH_URL` origin | Open the portal at the `AUTH_URL` address |
| `sign-in` says no verified organization | An old session without a verified issuer | Sign out and sign in once |
| `sign-in` says session expired | Lost session (restart without Redis, expired token) | Sign in again; use Redis for durable sessions |
| `403` `tenant_not_authorized` | The selected tenant is not registered, or your role there lacks `rbac.manage` | Register it, assign the role, or switch to your own organization |
| `graph` says another organization | The token was issued for a different tenant than the session | Sign out and sign in with the intended account |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1-3 Sign in and profile | Verified organization shown | | | | |
| 5 Account switching | No identity mix-up | | | | |
| 6 Refresh | No unexpected prompt | | | | |
| 7 Tenant persistence | Selection kept, per account | | | | |
| 8 Secondary tenant | Explicit failure, never home data | | | | |
| 9 Setup verification | `sign-in`, `graph` pass | | | | |

## Environments, inventory, agents, reports and exports

**Risk:** read-only. **Setup verification:** `power-apps-bap`,
`power-platform-api`, `arm`, `pva`.

**Prerequisites**

- An Entra role that sees the Power Platform area: Global Administrator, Global
  Reader, Power Platform Administrator or Dynamics 365 Administrator (activate it
  in PIM if your organization requires that), or the Portal Admin app role.
- Admin consent in your organization for PowerApps Service `user_impersonation`,
  the Power Platform API read scopes (at least `ResourceQuery.Resources.Read`) and,
  for ARM-backed reports, Azure Service Management `user_impersonation`
  ([resource inventory](power-platform-api-permissions.md#delegated-resource-inventory)).
- For the Microsoft 365 agent flows report, a recent interactive MFA in the same
  organization.

**Steps**

1. Open `/power-platform/environments`. Expect your environments with type,
   region and capacity. Open one card.
2. Open `/power-platform/inventory-reports` and the consolidated **Resource
   Landscape** report. Expect counts and an expandable resource list. If a scan was
   capped, expect a **loaded records only** label, never a total presented as
   complete.
3. Export CSV and JSON. Open the files. Expect the applied filters, sort, tenant,
   retrieval time and coverage information in them.
4. Open `/power-platform/inventory-reports/m365-agent-flows`. Expect data, or an
   **Extra sign-in needed** message (MFA). Finish the extra step and retry.
5. Open `/power-platform/copilot-studio`. Expect the agent list and counts. A tile
   or count that cannot be read must say why (consent, role, unavailable), not show
   zero.
6. Run Setup verification. Expect `power-apps-bap` and `power-platform-api` to pass
   and `arm` to pass or to name MFA.
7. **All Power Apps report (read-only; not yet executed).** In
   `/power-platform/inventory-reports`, open **All Power Apps**. Expect every app
   type in the tenant with a labeled **App type** column and a type filter whose
   counts add up to the rows loaded. Compare one environment's counts with
   `/power-platform/apps` for the same environment. Open a managed or App Builder
   app's details: expect an explanation instead of a launch link. Export CSV and
   expect the app type text, not codes.
8. **Agent conversation analytics (read-only; not yet executed).** Open one agent
   from `/power-platform/copilot-studio` and the same agent from the
   **Environments** agent list. Expect the same figures in both places, a sampling
   notice whenever the 30-day window was not read completely, and retention text
   when the environment runs a transcript retention job. Use an account without
   **Bot Transcript Viewer** and expect the role to be named, not zeros. Open
   `/power-platform/copilot-studio/user-prompt-report` and expect prompts without
   an Entra ID counted separately.
9. **Harness upgrade readiness (read-only; not yet executed).** On an agent page,
   find **Copilot harness upgrade readiness**. Expect counts and component names
   with a note that the estimate is heuristic. Compare the counts with the agent in
   Copilot Studio, and confirm no instruction text or topic body is shown.
10. **Flow owner names (read-only; not yet executed).** Open `/power-platform/usage`,
    choose **Power Automate**, and expect a **Flow owner** column. Compare three
    flows with Power Automate. A deleted owner, a flow with no owner and a flow
    missing from inventory must each be labeled. Without Microsoft Graph directory
    access, expect a notice that says so and owner IDs, not blank cells.
11. **License reclamation (read-only; not yet executed).** Open
    `/power-platform/licensing/reclamation`. Expect premium license products with
    seats assigned and purchased that match the Microsoft 365 admin center, and
    reclaim candidates that are disabled or show no sign-in for the period. Check
    three candidates in Microsoft Entra. The data sources panel must say Power Apps
    launches are **Not connected** and Power Automate runs are **Not measured**.
    Without `AuditLog.Read.All` or Microsoft Entra ID P1, expect the sign-in source
    to be **Unavailable**, never "no sign-in". Change the period to 30 and 180 days
    and export CSV. Nothing on this page changes a license.
12. **Environment list failures (read-only; not yet executed).** Open
    `/power-platform/dataverse-admin` and expect your Dataverse environments. With
    an account that has no Power Platform administrator role, expect **Power
    Platform denied access** and a **Try again** button, never "No Dataverse
    environments found".

**Expected result:** the same environments and agents you see in the admin center;
every gap explained with a cause, who can fix it and a next action.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Needs consent on `power-apps-bap` (`AADSTS65001`) | PowerApps Service `user_impersonation` is not approved | An Entra administrator grants only that permission in your organization |
| Needs consent on `power-platform-api` | `ResourceQuery.Resources.Read` is not in the token | Grant it; the row names the missing scope |
| Needs MFA on `arm` (`AADSTS50076`, `S2S33107`) | Azure Resource Manager requires interactive MFA or Conditional Access | Sign in again in the same organization and finish the step |
| Needs role on `power-apps-bap` or `power-platform-api` (HTTP 403) | No active Power Platform Administrator role (PIM) in this tenant | Activate or request the role. A 403 alone does not prove consent is missing |
| Unavailable, "different tenant selected" | A secondary tenant is selected | Switch to your signed-in organization |
| Passed, partial on `power-platform-api` | Recommended scopes (for example licensing) are not granted | Grant what the features you use need |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Environments | Matches the admin center | | | | |
| 2 Inventory report | Counts and honest coverage | | | | |
| 3 Exports | Filters and coverage in files | | | | |
| 4 M365 agent flows | Data, or MFA prompt that clears | | | | |
| 5 Agents | Counts, or a stated cause | | | | |
| 6 Setup verification | Core checks pass | | | | |
| 7 All Power Apps report | Counts match the apps page; kinds labeled | | | | |
| 8 Agent conversation analytics | Same figures everywhere; sampling and role stated | | | | |
| 9 Harness upgrade readiness | Counts match the agent; no content shown | | | | |
| 10 Flow owner names | Names match; every other state labeled | | | | |
| 11 License reclamation | Seats match admin center; sources stated honestly | | | | |
| 12 Environment list failures | Cause and retry, never an empty list | | | | |

## Apps, flows and Dataverse

**Risk:** read-only here. Deleting or sharing a flow and every Dataverse change
belong in [Governance and provider writes](#governance-and-provider-writes).
**Setup verification:** `flow-service`, `dataverse`.

**Prerequisites**

- Flow Service consent for `Flows.Read.All`. `Flows.Manage.All` is needed only to
  delete or share flows; it is expected to be absent if you only read
  ([Flow Service consent](power-platform-api-permissions.md#microsoft-flow-service-consent)).
- Dataverse `user_impersonation`, granted once per organization (not per
  environment), **and** a Dataverse security role in each environment you open
  ([Dataverse consent and environment access](power-platform-api-permissions.md#dataverse-consent-and-environment-access)).
- For step 7, a role that can read the solution tables and that Dataverse allows
  to export the solution, and the portal permission `portal.read`
  ([Solution analysis](power-platform-api-permissions.md#solution-analysis-dataverse-tables-read)).

**Steps**

1. Open `/power-platform/flows`, choose an environment, and expect its cloud flows.
2. Open one flow's run history and definition. Expect real data.
3. Open `/power-platform/dataverse-admin`, choose an environment where you hold a
   role. Expect tables and solutions.
4. Choose a second environment where you hold **no** role. Expect an access
   message (HTTP 401 or 403 from Dataverse), not an empty list.
5. Open `/power-platform/dataverse-storage` and `/power-platform/dataverse-analytics`
   for the same environment. Expect storage and analytics, or a stated cause.
6. Run Setup verification. Expect `flow-service` and `dataverse` to pass with
   **partial** coverage, because each samples one environment.
7. **Solution analysis (read-only; not yet executed).** Open
   `/power-platform/solutions/analyze`, choose a tenant, an environment and a
   representative unmanaged solution that contains canvas apps, cloud flows,
   environment variables (including one secret) and connection references. Keep
   **Also analyze the solution package** on and select **Analyze solution**.
   Expect the stages Check access, Read metadata, Export package, Analyze, then a
   report. Compare it with the same solution in Power Apps:
   - **Apps:** the document and client version fields, and last published versus
     last modified, match what Power Apps shows for each app.
   - **Environment variables and connections:** the current values and bound
     connections match the environment. The secret variable shows "Secret: value
     not shown" and never a value.
   - **Formulas:** open three findings and confirm each location and formula in
     Power Apps Studio. Heuristic findings are labeled with their confidence.
   - Download PDF, Markdown, HTML and JSON and search each for a known secret
     value. Expect none.
8. Select an installed **managed** solution and analyze it. Expect a metadata-only
   report whose coverage table says the package was not analyzed and why.
9. Start an analysis and select **Cancel**; expect it to stop. Start another and,
   in a second tab, start one more for the same tenant; expect a message that one
   analysis is already running. With `AZURE_ENDPOINT` unset, **Generate AI
   summary** must report "AI is not configured". When it is set, the panel must
   list what is sent before you select the button.
10. **Flow migration readiness (read-only; not yet executed).** Open
    `/power-platform/flows/migration-readiness`, choose a source environment that
    holds flows outside solutions and a different target environment. Expect each
    flow with one status (blocked, unknown, ready with manual steps, ready or out of
    scope) and the reasons. Compare three flows with Power Automate and the
    target's data policies. Afterward confirm nothing changed: no new solution, no
    moved flow, no export or import in either environment.
11. **Environment variables (read-only; not yet executed).** Open
    `/power-platform/environment-variables` for an environment with one Secret
    variable. Expect its name and type with "The portal does not read secret
    values", and expect the page's network response to contain no default value and
    no value row for that variable. Non-secret variables show their default and
    current values.
12. **Code apps and quarantine labels (read-only; not yet executed).** Open
    `/power-platform/dlp-impact` and expect code apps labeled **Code app**, not
    **Canvas app**, with a note on which app kinds are evaluated. In the
    **Environments** agent list, an agent whose quarantine status cannot be read
    must say **Quarantine status unknown**, never **Active**.
13. **Dataverse storage causes (read-only; not yet executed).** Open
    `/power-platform/dataverse-storage` and select **View tables** for an
    environment that holds audit, system job and note data (the **Top causes** tab
    opens first). Expect the causes ranked by size with shares that add up to about
    100%, each cause listing its tables, and an expanded row giving what the data is,
    what to do and a Microsoft Learn link. Compare the three largest causes with
    the sizes on the **All tables** tab and with the Power Platform admin center
    capacity page. When only row counts are available, expect the **Ranked by rows**
    notice. Nothing in this view deletes or changes data.

**Expected result:** data for environments where you hold roles; a stated cause for
the others.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Needs consent on `flow-service` | `Flows.Read.All` is not approved (`AADSTS65001`) | An Entra administrator grants it; see the guide above |
| Passed, partial on `flow-service` with `Flows.Manage.All` not granted | Delete and share will be refused | Expected unless you need those actions |
| Needs consent on `dataverse` | Tenant-wide Dataverse `user_impersonation` is missing | Grant it once for the organization |
| Needs role on `dataverse` (HTTP 401 or 403) | No Dataverse user or security role in the sampled environment | Add the user in that environment's settings and assign a role. Consent does not change this |
| Not run, "no environment with Dataverse" | Discovery returned none with Dataverse | Fix `power-apps-bap` first |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1-2 Flows | Real flows and runs | | | | |
| 3 Dataverse with a role | Tables and solutions | | | | |
| 4 Dataverse without a role | Access message, not empty | | | | |
| 5 Storage and analytics | Data or a stated cause | | | | |
| 6 Setup verification | Both pass, partial | | | | |
| 7 Solution analysis, unmanaged solution | Versions, publish dates, variables and findings match Power Apps; no secret in any download | | | | |
| 8 Solution analysis, managed solution | Metadata only, with the reason | | | | |
| 9 Cancel, one at a time, AI disclosure | Cancel stops; second run refused; nothing sent without the click | | | | |
| 10 Flow migration readiness | Statuses match; nothing created or changed | | | | |
| 11 Environment variables | Secret values never read or shown | | | | |
| 12 Code apps and quarantine labels | Code apps typed; unknown never shown as Active | | | | |
| 13 Dataverse storage causes | Causes ranked, shares near 100%, tables match All tables | | | | |

## Copilot credit reports

**Risk:** **async job** (submit, poll, download) and **write** (import into
guardrails). Setup verification checks readiness only and **never submits a
report**. **Setup verification:** `credit-readiness`.

**Prerequisites**

- A delegated user with Global Administrator, Power Platform Administrator or
  Dynamics 365 Administrator. Service principals and sovereign clouds are not
  supported. The API is in public preview.
- The Power Platform API consent from the previous section, and Copilot Credit
  consumption in the last 30 days.
- Read [Copilot Credit reporting](REFERENCE.md#copilot-credit-reporting) and
  Microsoft's [tutorial](https://learn.microsoft.com/en-us/power-platform/admin/programmability-tutorial-download-copilot-credit-usage-reports?tabs=power-automate).

**Steps** (do each once; the service can answer `429` to repeated submissions)

1. Open `/power-platform/copilot-studio/credit-governance?view=reports`. Leave the
   defaults: **Feature usage by agent/resource**, the previous 14 complete UTC
   days, **Summary**, **CSV**.
2. Choose **Generate report**. Expect a running status, a **retained operation
   URL** and a next-check time taken from the service's `Retry-After`. Copy the
   operation URL.
3. **Resume:** reload the page, set the same report type and dates, open **Resume
   an existing report**, paste the URL and choose **Resume report**. Expect it to
   continue the same job, not create a second one.
4. When it succeeds, choose **Download report (CSV)** and open the file. Expect
   `ResourceID`, `BilledCredits` and `NonBilledCredits` columns.
5. Choose **View report data**. Expect the rows, within the stated preview limits.
6. **Import and coverage semantics:** open `/power-platform/licensing/payg-guardrails`.
   Enter the report's **actual** start and end dates, then **Upload credit CSV**
   with the downloaded file. Expect imported totals and a line **Report coverage:
   (dates) (UTC, inclusive). Totals cover this range only.** and "Missing
   environment rows are unavailable, not zero consumption." Try a file with no
   dates entered: the upload stays disabled.
7. Run Setup verification. Expect `credit-readiness` to pass with partial coverage.
8. **Allocation and billing plans (read-only; not yet executed).** In
   `/power-platform/copilot-studio/credit-governance`, open the allocation panel for
   two environments. Expect each environment's own allocation (they differ unless
   they truly match), capacity available to allocate, and credits drawn
   automatically from tenant capacity, matching the Power Platform admin center.
   Do not save anything. Open `/power-platform/licensing/billing-policies` and, if
   the tenant has more plans than fit on one page, expect all of them or a notice
   that more exist.

**Expected result:** the same rows the admin center shows; coverage stated
honestly; no second job from a resume; a cross-month or undated import cannot
enforce a current-month budget.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Needs role on `credit-readiness` | The token lists directory roles and none is Global, Power Platform or Dynamics 365 Administrator | Use an account with one of those roles (a Global Reader cannot generate) |
| Passed, partial "role could not be confirmed" | The token carries no directory role list | Try the report; the service decides |
| Submission returns `429` | Service protection limit | Wait at least the `Retry-After`; never loop |
| `403` on submit | Not an authorized administrator, or an application token | Sign in as a delegated administrator |
| `404` | Reports are not available for this tenant | Confirm preview availability with Microsoft |
| Needs MFA on pay-as-you-go spend | The spend read uses Azure Resource Manager | Complete MFA and retry |
| Importing a billing-by-environment report | Different funding categories | Import only the feature report |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 2 Submit | Running, operation URL retained | | | | |
| 3 Resume | Same job continues | | | | |
| 4 Download | Expected columns | | | | |
| 5 View data | Rows within limits | | | | |
| 6 Import | Totals and coverage stated | | | | |
| 7 Setup verification | `credit-readiness` passes | | | | |
| 8 Allocation and billing plans | Per-environment allocation; every plan or a notice | | | | |

## Settings, approvals, callbacks and alerts

**Risk:** **write**, all portal-local, except the test notification, which sends a
message to your webhook. **Setup verification:** `config-human-review`,
`config-alerts`, plus the storage checks.

**Prerequisites**

- Cosmos DB for saved settings and audit ([setup](STORAGE.md#setting-up-durable-storage)),
  Redis for human review (production requires it),
  `PORTAL360_HITL_CONNECTOR_SECRET`, and the human review custom connector
  registered against this portal's origin with its callbacks.
- For alerts: `PORTAL360_ALERT_WEBHOOK_URL` (a secret) and, optionally,
  `PORTAL360_ALERT_WEBHOOK_FORMAT` and `PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS`.
  For scheduled runs: `PORTAL360_CRON_SECRET`. A Portal Operator or Admin.

**Steps**

1. **Saved settings:** change a saved user setting (for example a theme or a saved
   filter), reload, then restart the portal. Expect it to persist. With Cosmos DB
   unreachable, expect an error, never a silent local copy.
2. **Approvals:** raise a Copilot Studio connector-risk review through the
   connector, then open `/power-platform/governance/human-review`. Expect the
   request in the queue. Choose **Approve** on one and **Reject** on another.
   Expect each response to reach the originating flow.
3. **Callbacks:** with the right `PORTAL360_HITL_CONNECTOR_SECRET`, post a
   callback from the connector; expect it accepted. With a wrong secret, expect it
   refused.
4. **Alerts:** open `/power-platform/governance/alerts`, enable alerts, choose
   **Save settings**, then **Send test notification**. Expect one message in your
   channel. Choose **Run now** and expect the status to update.
5. **Change freeze windows and admin activity:** at
   `/power-platform/governance/admin-activity`, add a throwaway freeze window,
   confirm it lists, then remove it. Open the page's activity list and expect your
   saved setting and approval to appear in the audit trail.
6. Run Setup verification. Expect `config-human-review` to pass; `config-alerts`
   passes only when a webhook is set.

**Expected result:** settings and audit survive a restart; approvals and callbacks
reach their flows; the test message arrives; every change appears in the audit
trail.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Settings or audit error "storage unavailable" | Cosmos DB unreachable, not authorized, or a container is missing | See [Storage restart durability](#storage-restart-durability-redis-and-cosmos-db) |
| Human review reads and writes fail | No Redis in production | Configure Redis |
| Callback refused | Wrong or missing connector secret | Match `PORTAL360_HITL_CONNECTOR_SECRET` on both sides |
| "No webhook is configured" | `PORTAL360_ALERT_WEBHOOK_URL` is unset | Set it and restart |
| Webhook refused | The host is not allowed | Add the domain to `PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS` |
| Scheduled run is not authorized | `PORTAL360_CRON_SECRET` unset or mismatched | Set the same secret in the scheduler |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Saved settings | Persist across restart | | | | |
| 2 Approvals | Queue and responses work | | | | |
| 3 Callbacks | Secret enforced | | | | |
| 4 Alerts | Test message arrives | | | | |
| 5 Freeze window and audit | Listed, removed, audited | | | | |

## Governance and provider writes

> **WRITE STEPS. Run these only in an approved, disposable environment, never in a
> production tenant or environment.** Every step below changes real
> configuration or data in Microsoft services. Get written approval first, use an
> environment created for this test, record what you change, and undo it. The
> automation that wrote this checklist did not run any of it, and Setup
> verification never does.

**Risk:** write. **Setup verification:** none (manual only).

**Prerequisites**

- A **disposable** environment and tenant approved for testing, the provider role
  each change needs, a Portal Operator or Admin (`portal.write`), and the
  write-capable delegated scopes for the area you test (for example
  `EnvironmentManagement.Settings.ReadWrite`, `Licensing.BillingPolicies.ReadWrite`,
  `Flows.Manage.All`). Read-only grants are not enough.
- A written list of the exact settings you will change and their original values.

**Steps** (pick only the areas you intend to use)

1. Environment: create a throwaway environment, then delete it.
2. Tenant settings and environment management settings: change one low-risk
   setting on the disposable environment, confirm, then restore the original.
3. Flows: create a test flow, share it with one test user (`Flows.Manage.All`),
   then delete it.
4. Role assignments: assign a Power Platform role to a test principal, then remove
   it.
5. Governance policies: create, update and delete one rule-based policy scoped to
   the disposable environment, and one environment group.
6. Billing policy: only in a billing sandbox you are authorized to change.
7. After each change, open `/power-platform/governance/admin-activity` and expect
   an audit record for it. Expect a Portal Viewer to be refused every one of these
   actions.

**Expected result:** each change takes effect in the provider, appears in the audit
trail, and can be reverted; a viewer is refused; a denied provider write shows the
provider's refusal, not success.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Viewer sees "Role needed" | Expected: `portal.write` is required | Use a deliberately assigned operator or admin account |
| Provider `403` | The provider role is missing or inactive | Activate or assign it in the provider; do not widen consent from the status alone |
| Needs consent on a write | Only read scopes are approved | Have an Entra administrator review the minimum write scope |
| Audit record missing | Cosmos DB audit write failed (best effort) | See the storage section |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Environment create and delete | Works, audited | | | | |
| 2 Settings | Applied and restored | | | | |
| 3 Flows | Create, share, delete | | | | |
| 4 Role assignment | Added and removed | | | | |
| 5 Governance policy and group | Created and removed | | | | |
| 6 Billing policy | Changed and restored, or skipped | | | | |
| 7 Viewer refused | Every action refused | | | | |

## Assistant inference

**Risk:** write (billable inference; Dataverse writes need explicit approval).
**Setup verification:** `config-assistant` (settings only).

**Prerequisites**

- `AZURE_ENDPOINT` and `AZURE_AI_DEPLOYMENT` set, a compatible deployment, and an
  Azure RBAC inference role for the signed-in user (for example Cognitive Services
  OpenAI User). Inference costs money.

**Steps**

1. Open the assistant from the portal. Ask a read-only question about your
   environments ("How many environments do I have?").
2. Expect an answer built from your own data. Tools are limited to Power Platform
   and Dataverse.
3. Ask for a write (for example, to update a record in the disposable environment).
   Expect an explicit approval step before anything changes. Decline it.
4. Remove `AZURE_ENDPOINT` and restart. Expect the assistant to say it is not set
   up, not to invent tenant data.

**Expected result:** a grounded answer for a read; an approval gate for a write;
no invented data when unconfigured.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| `config-assistant` Not configured, "incomplete" | Only one of the two settings is set | Set both |
| `401` or `403` from the model | The signed-in user lacks the inference role | Assign the Azure RBAC role |
| Deployment not found | `AZURE_AI_DEPLOYMENT` does not match the endpoint | Fix the deployment name |
| Write tools missing | The account lacks `portal.write` | Use an operator or admin |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1-2 Read question | Grounded answer | | | | |
| 3 Write request | Approval required | | | | |
| 4 Not configured | No invented data | | | | |

## Managed Apps

**Risk:** async job and write. **Setup verification:** `config-managed-apps`
(settings only).

**Prerequisites**

- The dedicated worker, enrolled and reachable over private HTTPS, per the
  [worker runbook](managed-apps-worker.md) and [portal configuration](managed-apps.md):
  `MANAGED_APPS_WORKER_URL`, `MANAGED_APPS_WORKER_SECRET`,
  `MANAGED_APPS_TENANT_ID`, `MANAGED_APPS_USER_ID`,
  `MANAGED_APPS_ENVIRONMENT_ID`, `MANAGED_APPS_PLAYER_ORIGIN`, plus
  `MANAGED_APPS_AI_ENDPOINT` and `MANAGED_APPS_AI_MODEL` for generation. A
  disposable environment, and a Portal Operator or Admin.
- `pnpm dev` does not start the worker.

**Steps**

1. Open `/power-platform/managed-apps`. Expect the worker's status, or a clear
   message if it is not set up.
2. Describe a small app and generate it. Expect a draft to review, not an
   automatic deployment.
3. Review and approve, then deploy to the disposable environment. Expect the
   deployment to complete or fail with a stated cause.
4. Delete the test app from the environment.

**Expected result:** generation produces a reviewable draft; deployment needs your
approval; failures name a cause.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| `config-managed-apps` Not configured | A worker setting is missing | Set all six worker settings |
| "CLI sign-in required" | The worker has no signed-in CLI | Sign the worker in per the runbook |
| Environment changed | The configured environment differs from the request | Align `MANAGED_APPS_ENVIRONMENT_ID` |
| Generation `429` | Per-user generation limit | Wait and retry |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Worker status | Reachable or explained | | | | |
| 2 Generate | Draft to review | | | | |
| 3 Deploy | Needs approval; completes | | | | |
| 4 Cleanup | App removed | | | | |

## Storage restart durability (Redis and Cosmos DB)

**Risk:** write (you save a setting and add a test registration, then remove it).
**Setup verification:** `storage-redis`, `storage-cosmos`, `storage-app-data`,
`storage-history`, `storage-runtime`. These prove reachability and authorization.
They do **not** prove data survives a restart: this section does.

**Prerequisites**

- Follow [Setting up durable storage](STORAGE.md#setting-up-durable-storage).
- **Cosmos DB:** create the database and containers yourself first, because
  data-plane roles cannot create them. Use `COSMOS_DB_DATABASE_ID` as the database
  name (the code default is `portal360`; `.env.example` uses
  `power-platform-portal`) and these containers: `audit-logs` (`/tenantId`),
  `user-settings` (`/userId`), `drift-snapshots` (`/tenantId`) and
  `payg-guardrails` (`/tenantId`). Then assign the runtime identity the built-in
  **Cosmos DB Built-in Data Contributor** data-plane role
  (`00000000-0000-0000-0000-000000000002`); it includes `readMetadata`. The Data
  Reader role (`...0001`) cannot save settings.
- **Redis:** `REDIS_URL`, or `AZURE_REDIS_HOST` with `AZURE_REDIS_USE_ENTRA_ID=true`.
- Set `PORTAL_STORAGE_HISTORY_DIR` to a persistent, private directory.

```powershell
# NOT EXECUTED. Replace every placeholder; confirm against the current Azure CLI docs first.
az cosmosdb sql database create --resource-group "<resource-group>" --account-name "<account>" --name "<database id>"
az cosmosdb sql container create --resource-group "<resource-group>" --account-name "<account>" --database-name "<database id>" --name audit-logs --partition-key-path "/tenantId"
az cosmosdb sql container create --resource-group "<resource-group>" --account-name "<account>" --database-name "<database id>" --name user-settings --partition-key-path "/userId"
az cosmosdb sql container create --resource-group "<resource-group>" --account-name "<account>" --database-name "<database id>" --name drift-snapshots --partition-key-path "/tenantId"
az cosmosdb sql container create --resource-group "<resource-group>" --account-name "<account>" --database-name "<database id>" --name payg-guardrails --partition-key-path "/tenantId"
az cosmosdb sql role assignment create --resource-group "<resource-group>" --account-name "<account>" --role-definition-id 00000000-0000-0000-0000-000000000002 --principal-id "<runtime-identity-object-id>" --scope "/"
```

**Steps** (the procedure in [Restart durability check](STORAGE.md#restart-durability-check))

1. Run Setup verification. Expect the storage rows to pass and **Storage and
   durability** on **Tenants & roles** to show no **Needs action** rows.
2. **Sessions:** note that you are signed in, restart the portal process, reload.
   With Redis you stay signed in; without it you sign in again, and the panel says
   so.
3. **Saved settings and audit (Cosmos DB):** save a user setting and perform an
   audited action. Restart. Expect the setting and the audit record to remain
   (Cosmos DB Data Explorer, or the audit queries in the portal).
4. **Tenants and roles (files):** add a test tenant registration or role override,
   restart, expect it listed, then remove it.
5. **Storage history:** open Environments so a snapshot is recorded, restart, and
   expect the history still present.
6. **Outage (optional, non-production):** block the portal's access to Redis.
   Expect the panel and one `[Storage]` log line to report the fallback, and
   restoring access to clear it.

**Expected result:** sessions (with Redis), settings, audit and file-backed data
survive a restart; an outage is reported as a fallback, never as healthy.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| `storage-cosmos` Needs role (`forbidden`) | The runtime identity has no data-plane role (`readMetadata` is a separate action) | Assign the Data Contributor role |
| `storage-cosmos` Unavailable (`database_not_found`, `container_not_found`) | The database or a container was not pre-created | Create it with the partition key above |
| `storage-cosmos` Needs role (`data_read_denied`) | Metadata is readable but items are not | Assign Data Contributor, not only a metadata role |
| `storage-redis` Not configured (`entra_flag_missing`) | `AZURE_REDIS_HOST` without `AZURE_REDIS_USE_ENTRA_ID=true` | Set the flag |
| `storage-app-data` Passed, partial (`ephemeral_location`) | The directory is one the host may clear | Point `PORTAL_STORAGE_HISTORY_DIR` at persistent storage |
| `storage-runtime` Unavailable | This process fell back to memory or a write failed | Fix the named backend, then restart to clear the flag |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Storage rows | No Needs action | | | | |
| 2 Sessions | Survive (Redis) | | | | |
| 3 Settings and audit | Survive | | | | |
| 4 Tenants and roles | Survive | | | | |
| 5 Storage history | Survives | | | | |
| 6 Outage | Fallback reported | | | | |

## Environment telemetry

**Risk:** read-only. **Setup verification:** `app-insights` (token and `Data.Read`
only; no query). How the page finds a destination, and what it can and cannot
prove, is in [Environment telemetry](REFERENCE.md#environment-telemetry).

**Prerequisites**

- Consent for Azure Monitor Logs `Data.Read`, Azure Service Management
  `user_impersonation` and PowerApps Service `user_impersonation`
  ([Environment telemetry](power-platform-api-permissions.md#environment-telemetry)).
- Your own Azure RBAC on the Application Insights resource (Reader on the
  subscription for Resource Graph, Monitoring Reader on the component, and Log
  Analytics Reader where the workspace needs it).
- An environment that exports to Application Insights ([Data export](https://learn.microsoft.com/power-platform/admin/set-up-export-application-insights)).

**Steps**

1. Open `/power-platform/environment-telemetry`. Expect one row per environment
   with destination, status, failed-operation share and last telemetry.
2. Open a drilldown for an environment that exports. Expect volume, failures,
   latency and top failing operations. A missing signal must never show as zero.
3. Open an environment with no export. Expect **Not detected** or **Not
   configured**, not an error.
4. With a user who lacks Azure access to the resource, expect **No access**, not an
   empty chart.
5. Run Setup verification. Expect `app-insights` to pass, partial.

**Expected result:** real telemetry for environments that export; honest labels for
the rest.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Needs consent on `app-insights` | Log Analytics `Data.Read` is not approved | An Entra administrator grants it |
| "No access" on a drilldown | You lack Azure RBAC on the resource | An Azure administrator assigns Reader or Monitoring Reader |
| "Not detected" | The environment does not export, or you cannot read its destination | Configure Data export, or check access |
| Needs MFA | Azure Resource Manager step-up | Sign in again and finish MFA |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Overview | One row per environment | | | | |
| 2 Drilldown | Real signals | | | | |
| 3 No export | Honest label | | | | |
| 4 No Azure access | "No access" | | | | |
| 5 Setup verification | `app-insights` passes | | | | |

## Microsoft Purview

**Risk:** read-only (one documented read-only search `POST`). **Setup
verification:** `purview` (token and `Purview.DelegatedAccess` only; no call).
Consent, roles and the API inventory are in
[Microsoft Purview](power-platform-api-permissions.md#microsoft-purview) and
[the reference](REFERENCE.md#microsoft-purview). Purview data governance is being
consolidated into Microsoft Fabric.

**Prerequisites**

- Delegated consent for the Azure Purview API (application ID
  `73c2949e-da2d-457a-9607-fcc665198967`, `https://purview.azure.net/.default`; the
  permission is `Purview.DelegatedAccess`) in your organization.
- Your own Purview roles (Data Map collection roles, Unified Catalog roles). Consent
  does not grant data access.
- The signed-in organization selected (the page refuses a different selected tenant).

**Steps**

1. Open `/power-platform/purview`. Expect the **Overview** with one row per API
   surface and its status.
2. For each section your roles allow, expect **Available** with data. For one you
   lack a role for, expect **No access** and the role Purview documents.
3. Search assets, and open one lineage view. Expect results within the stated caps.
4. Select a different tenant in the switcher. Expect the page to refuse and say to
   switch back.
5. Run Setup verification. Expect `purview` to pass, partial.

**Expected result:** accurate per-section status; no blank page for a role gap.

**Common failures and fixes**

| Symptom | Cause | Fix |
| --- | --- | --- |
| Needs consent on `purview` | `Purview.DelegatedAccess` is not approved | An Entra administrator grants it |
| "No access" for a section | A Purview role is missing | A Purview administrator assigns it |
| "Not provisioned" | The account or service is not in this tenant | Check the account name or tenant endpoint |
| Page refuses the tenant | A secondary tenant is selected | Switch to the organization you signed in to |

**Results**

| Step | Expected | Result | Date | Who | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Overview | Row per surface | | | | |
| 2 Sections | Available or role named | | | | |
| 3 Search and lineage | Results within caps | | | | |
| 4 Wrong tenant | Refused clearly | | | | |
| 5 Setup verification | `purview` passes | | | | |

## Sign-off

Record one row per run. Paste Setup verification's **Copy summary** into the notes;
it is safe to share.

| Date | Who | Environment or tenant (a label, not an ID) | Setup verification result | Sections completed | Open findings |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

An integration is **verified** only when its section here is ticked by a person who
saw the result in a live tenant. Until then it stays "configured".
