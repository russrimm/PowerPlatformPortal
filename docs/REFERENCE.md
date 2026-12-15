# Power Platform & Copilot Studio portal: full reference

> This is the detailed reference. For an overview with screenshots, see the
> [README](../README.md).

**Contents:** [Local setup](#local-setup) ·
[Feature prerequisites and persistence](#feature-prerequisites-and-persistence) ·
[Commands](#commands) ·
[Operator diagnostics and report sorting](#operator-diagnostics-and-report-sorting) ·
[Readiness validation evidence](#readiness-validation-evidence-and-remaining-gates) ·
[Admin activity, alerts, and tenant posture](#admin-activity-alerts-and-tenant-posture) ·
[Environment telemetry](#environment-telemetry) ·
[Why you cannot see something](#why-you-cannot-see-something) ·
[Copilot Credit reporting](#copilot-credit-reporting) ·
[Solution analysis](#solution-analysis) ·
[Consolidated inventory reports](#consolidated-inventory-reports)

A standalone extraction of the Power Platform functionality from the maintainer's
earlier private portal (PortalofPortals, which is not public), retaining its
original page implementations, visuals, responsive shell, light/dark/system
themes, Entra sign-in, authorization, and live service clients. The original
repository is not a runtime dependency and has not been modified.

All **64 original page routes and 255 Power Platform API routes** are preserved.
The home page is the signed-in landing page at `/`; `/power-platform` redirects
to it, so there is one home. Standalone additions are recorded separately in
`extraction-manifest.json` (`standaloneAdditions`), so the original baseline is
never rewritten: the
[Admin activity](#admin-activity-alerts-and-tenant-posture) and Alerts pages,
their APIs, the home page's tenant posture panel, and the read-only
[Environment telemetry](#environment-telemetry) page and its APIs.
Navigation, workspace tabs, search, route catalog, and the optional assistant
are scoped to Power Platform and Copilot Studio. Supporting identity/profile,
tenant selection and registration, directory lookup, Azure subscription lookup
for billing, audit queries, human review, and Managed Apps endpoints remain;
there are no unrelated Microsoft 365, Intune, Azure, Foundry, Fabric, or DevOps
product pages. Shared Graph/Azure token helpers are integration dependencies,
not additional product surfaces.

Navigation is organized by task: **Agents**, **Environments & releases**,
**Apps & flows**, **Dataverse & security**, **Governance & audit**, and
**Costs, capacity & usage**, in that order. Each menu (an "area" in the left
navigation) has at most five destinations; opening a menu closes the other menus.
Related reports and advanced tools appear in workspace tabs instead of long
sidebar lists, and each workspace carries the same name as the link that opens
it. Menu search still finds individual reports, and saved page favorites remain
direct links.

The audit and monitoring pages sit with the area they belong to:
**Governance & audit** holds Data policies (DLP), Connectors & human review,
Tenant settings & roles (tenant settings, role assignments, cross-tenant
reports), **Audit & alerts** (admin activity, tenant drift, alerts), and
Microsoft Purview. **Apps & flows** ends with **Run logs & telemetry** (desktop
flow runs, Dataverse logs, environment telemetry), and **Costs, capacity &
usage** ends with **Usage & adoption** (usage, app launches, recommendations,
known issues). Page addresses did not change, and saved favorites and hidden
pages keep working because workspace and group ids are unchanged.

The home page reads top to bottom: a statement of purpose and the search
button; the **Needs attention** strip (three rows, then **Show all N**); **What
do you want to do?**, eight verb-first job cards (Find an environment, Find an
app, flow, or agent, Troubleshoot a failure, See who has access, Review data
policies, Check capacity and cost, Review recent changes, Approve a request)
whose data lives in `src/lib/home-jobs.ts`; a compact **At a glance** row of
figures; and **Browse by area**, which lists the same areas in the same order
with every destination and a one-line description. Browse by area is an open
grid on wider screens and closed accordions on small screens (native
`<details>`, so they work without JavaScript). **More resources** links the
published [Microsoft Copilot and Agentic Platform chart](https://www.russrimmerman.com/copilot-agentic-platform/),
a separate site that opens in a new tab.

## Local setup

Use **Node 24.16.0** (`.nvmrc`) and **pnpm 10.34.5** (`packageManager`).
The supported Node ranges are `^22.22.3 || ^24.15.0 || >=26.0.0`;
Node 23 and 25 are not supported. Local readiness checks used Node 26.13.0.
Install Node and pnpm before running these commands; Corepack is not bundled
with every supported Node release.

**Dependency source:** `pnpm-lock.yaml` records package names, versions and
integrity hashes only. It contains no registry host or tarball URL, so pnpm
downloads from the registry configured for your machine, which is the public
npm registry (`https://registry.npmjs.org/`) unless your own `.npmrc` says
otherwise, and verifies every tarball against the recorded hash. No private
feed or credentials are needed, and the repository has no `.npmrc`. If your
network requires a private mirror or proxy, set `registry` in your user-level
`.npmrc`; the lockfile works with any registry that serves identical package
contents. Do not put credentials or tarball URLs in the lockfile, and do not
disable TLS. A test (`tests/unit/ci-workflow.test.ts`) fails if tarball URLs or
hosts are added back to the lockfile.

pnpm 10 skips dependency build scripts by default and prints an "Ignored build
scripts" notice after install (for `core-js`, `esbuild`, `protobufjs` and
`unrs-resolver`). That is expected; typecheck, lint, tests and the production
build all pass without approving them.

```powershell
# From the repository root (the folder that contains package.json):
pnpm install --frozen-lockfile
if (!(Test-Path .env.local)) { Copy-Item .env.example .env.local }
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
# Set AUTH_SECRET to the generated value and fill in the Entra settings.
pnpm dev
```

Open `http://localhost:3100`. This is a separate application and port, not another
portal's development server. To use a different port, configure the same
origin in `AUTH_URL`, the Entra redirect URI, and `pnpm exec next dev --port N`.
Do not run two apps on the same origin with the same auth cookie namespace.
Set both `AUTH_COOKIE_NAMESPACE` and `NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE` to
the same app-specific value. Authentication and active-tenant cookies share
that namespace, since browsers share cookies across localhost ports. The
standalone portal ignores unnamespaced tenant cookies set by an older portal;
it never imports or clears them. Development and production each read their
own cookie variant so an old secure cookie cannot override a local selection.
Saved selections are also isolated by verified account and organization; an
old account's selection cannot become a new account's default.

Create a **dedicated Entra web app registration** and client credential using
the [permissions and registration guide](power-platform-api-permissions.md).
Register `http://localhost:3100/api/auth/callback/azure-ad` as a Web redirect URI
(and the corresponding HTTPS URI for deployment). Also register the canonical
root, `http://localhost:3100/`, for federated logout return. Configure `AZURE_TENANT_ID`,
`AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AUTH_URL`, and a fresh `AUTH_SECRET`.
Credential precedence is `AUTH_MICROSOFT_ENTRA_ID_ID` /
`AUTH_MICROSOFT_ENTRA_ID_SECRET`, then `AUTH_AZURE_AD_CLIENT_ID` /
`AUTH_AZURE_AD_CLIENT_SECRET`, then `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`.
Use one consistent pair; an old higher-priority alias can override a new value.
No source credentials, browser sessions, tenant exports, runtime data, or
environment files are included.

Sign-in defaults to Entra's **organizations** authority and an account chooser.
Entra discovers the selected work/school account's organization; the portal
verifies the ID-token signature, audience, issuer and tenant before using it.
UPN/domain hints and browser tenant selections never grant tenant access.
`AZURE_TENANT_ID`, `HOME_TENANT_ID`, and the legacy
`AUTH_AZURE_AD_TENANT_ID` do not pin interactive sign-in. Set the separate
`AUTH_SIGNIN_TENANT_ID` to an organization GUID only for an intentional
single-organization restriction; otherwise leave it unset or `organizations`.
The verified organization controls the default tenant, delegated resource
tokens, refreshes, and account-scoped caches. Guest accounts use Entra's issued
organization, not a tenant guessed from their UPN.

Cross-organization sign-in requires a registration supporting **Accounts in any
organizational directory**, plus admission/service-principal creation and any
required administrator consent in the intended organization. Changing local
authority does not convert a single-tenant registration or grant permissions.
Existing sessions created before verified account binding must sign in once
again. Choose the intended account; refresh cannot silently switch it back to
the configured deployment tenant. Explicit registered resource selections still
require per-tenant authorization. Unsupported secondary delegated inventory
fails explicitly instead of returning the signed-in organization's data.

Sign-in requests only OIDC, offline access, and delegated Graph `User.Read`.
Additional integrations need administrator-approved delegated permissions for
the feature being used: Graph directory/group reads for owner and user pickers,
Graph audit-log queries for audit reports, Power Platform API, Power Apps
Service/BAP, Power Automate, Dataverse `user_impersonation`, and Azure Resource
Manager for billing/subscription/cost operations. Grant only the permissions
needed for your chosen features. The user must independently hold the required
Power Platform, environment, Dataverse, billing, and Copilot Studio roles.
Custom connectors, premium features, analytics/transcript access, tenant
settings, and preview APIs may need additional licenses or tenant enablement.
Authentication does not create these grants, install solutions, or enable
features. Errors from missing consent or configuration are not simulated away.
The current authority and resource-host validators support the commercial
public cloud only, not sovereign clouds or personal Microsoft accounts.

If Copilot Studio reports that Power Platform denied agent inventory access,
the inventory service returned HTTP 403 rather than a temporary outage. Verify
the selected tenant and the signed-in user's active Power Platform Administrator
role (including PIM activation when required), then sign out and back in to
refresh claims. If access remains denied, have an Entra administrator review
the app's delegated Power Platform permissions and consent. The standalone
agent-list API preserves this denial as HTTP 403; it does not bypass permissions
or substitute an empty agent list.

`reauth_required` does not by itself mean the portal session expired. The
observed agents failure was **AADSTS65001** during Power Apps Service/BAP
environment discovery (`https://service.powerapps.com/.default`, delegated
`user_impersonation`), requiring consent in the signed-in organization. This is
distinct from ResourceQuery permissions and from the observed M365 agent-flows
failure: **AADSTS50076** nested in **S2S33107** during an ARM OBO/PFT exchange,
requiring interactive Azure MFA/Conditional Access in that same organization.
The UI preserves safe consent/interaction guidance without automatically
signing out an otherwise valid portal session. An authorized administrator/user
must complete the indicated external action and retry; no grants, MFA bypass,
or fallback data are provided.

Portal RBAC defaults to **viewer**. Use the existing `PortalAdmin`,
`PortalOperator`, or `PortalViewer` app roles, or explicit `RBAC_*` mappings
described in [the app-role guide](rbac-entra-app-roles.md). Authorization is
bound to the verified tenant and object ID, not to an email address: the
`RBAC_*` email, domain, group and object-ID lists apply to the operator tenant
(`HOME_TENANT_ID`) unless an entry is scoped as `<tenant-guid>:<value>`, and
another tenant's identity is not admitted to a tenant unless it comes from the
operator tenant or holds an explicit assignment. For public or internet-facing
deployments use a single-tenant registration with `AUTH_SIGNIN_TENANT_ID` set to
your tenant GUID. The [identity model](rbac-entra-app-roles.md#identity-model)
explains the rules, the migration, and the residual limitations.
API authorization, CSRF, nonce-based CSP, tenant scoping, audit logging, and
approval-before-write remain enforced. The new Power Platform layout also
requires an authenticated session for every Power Platform page.
Tenant registrations and per-tenant roles are managed by a portal administrator
at `/multi-tenant/admin`, accessible through the tenant switcher.

## Feature prerequisites and persistence

[docs/STORAGE.md](STORAGE.md) is the single guide to what the portal stores, which
backend holds it, what survives a restart, how to set up durable storage, and how
to check it. This section summarizes the dependencies; follow that guide for
setup and verification. Administrators can see the live answer at **Tenants &
roles** (`/multi-tenant/admin`), under **Storage and durability**, which reads the
authenticated `GET /api/admin/storage-health` endpoint. The unauthenticated
`/api/auth/check` stays a minimal liveness probe.

- **Redis:** production human review requires Redis and returns an explicit
  unavailable error without it. Redis also persists sessions/tokens and shared
  rate-limit state. Configure `REDIS_URL` or the supported Azure Redis/Entra
  settings; set `PORTAL360_REQUIRE_REDIS=1` to require configuration at startup.
  That checks configuration presence, not connectivity: use the storage health
  check for reachability and authorization. Without a working Redis, sessions
  and rate limits fall back to process memory (lost on restart, not shared across
  instances) and the portal reports the fallback once per change in the log and
  in the panel. Development human-review memory storage is ephemeral and logs a
  warning.
- **Cosmos DB:** optional durable audit/preferences/drift/pay-as-you-go stores.
  Configure `COSMOS_DB_ENDPOINT`, `COSMOS_DB_DATABASE_ID`, pre-created
  containers, and the runtime identity's Cosmos DB data-plane role (the built-in
  Data Contributor role, which includes `readMetadata`); use
  `PORTAL360_REQUIRE_COSMOS=1` to require configuration at startup, not
  connectivity. **Saved user settings require Cosmos DB** and return an error when
  it is unavailable. Audit write failures are logged and recorded for the health
  panel but do not block the sensitive action, so watch the panel (or enable
  `PORTAL360_STORAGE_HEALTH_INTERVAL_MIN`) where audit data matters.
- **Local state:** tenant registrations, role overrides, and file-backed stores
  create a new private `App_Data` directory here when used. Mount durable,
  access-controlled storage for single-instance deployment. Never copy the
  another portal's runtime files or use this file store as shared multi-node
  coordination.
  Redis does not make the file-backed tenant registry or per-tenant RBAC safe
  for concurrent multi-instance writes. Do not deploy this extraction as
  multiple writers without implementing shared transactional storage first.
  A data file that cannot be read fails closed (an error, never "no data") and
  is not overwritten.
- **Human review:** configure a new `PORTAL360_HITL_CONNECTOR_SECRET`, register
  the custom connector against this app's origin, and configure its callbacks
  and Redis. Existing requests and external flow subscriptions are not migrated.
- **Assistant:** `AZURE_ENDPOINT` and `AZURE_AI_DEPLOYMENT` enable the optional
  live assistant; its identity needs inference access. Tools are limited to
  Power Platform and Dataverse; Dataverse writes still require explicit approval.
- **Managed App Builder:** the included
  [worker runbook](managed-apps-worker.md) and
  [portal configuration](managed-apps.md) document a separately enrolled,
  dedicated worker, pinned Managed Apps CLI, private HTTPS transport, Docker
  Linux-container build image, and environment enablement. Source lives in
  `tools\managed-apps`. This worker is **not** started by `pnpm dev`, and no
  login, deployment, or environment change is performed automatically.
- **Readiness/agent handoffs:** generated PAC/CLI commands and agent workspaces
  still require the operator's installed tooling, authenticated context,
  approved permissions, and downstream deployment/evaluation services.
  Solution and agent analysis code, downloads, reports, and review flows are
  preserved, not replaced with sample results.

`docs\ENVIRONMENT-VARIABLES.md` documents the standalone environment settings.
Optional browser/server Application Insights telemetry is configured using
`APPLICATIONINSIGHTS_CONNECTION_STRING`.

## Commands

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

For a production check alongside a running development server, set
`$env:PORTAL360_ISOLATED_BUILD='1'` for `pnpm build` to use the dedicated
`.next-production-check` directory. Keep that setting for `pnpm exec next start
--port 3197` if testing this output, use a matching `AUTH_URL` and registered
callback for authenticated tests, then remove the override afterward:

```powershell
$env:PORTAL360_ISOLATED_BUILD='1'
pnpm build
# Do not start a second server on an occupied port.
# In a separate shell with the same flag, set AUTH_URL for the test origin
# and run: pnpm exec next start --port 3197
Remove-Item Env:\PORTAL360_ISOLATED_BUILD
```

The default build/start directory remains `.next`.

### Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`.
It has read-only repository permissions, uses no secrets, and cancels
superseded runs of the same pull request. On a clean `ubuntu-latest` runner,
with Node from `.nvmrc` and pnpm from the `packageManager` field, it runs these
commands in order and stops at the first failure:

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint      # fails on errors only; the existing warnings do not fail it
pnpm test
pnpm build     # the normal .next build, no PORTAL360_ISOLATED_BUILD
```

The production build needs no environment values: Entra, Redis and Cosmos
settings are read when the server starts, not when it builds, so CI supplies
none. The isolated `.next-production-check` output is only for building beside a
running development server and is not used in CI. `.github/workflows/pages.yml`
is separate and unchanged apart from its actions being pinned to commit SHAs; it
publishes only the public landing page.

### Dependency updates, pinned actions and secret scanning

Dependabot (`.github/dependabot.yml`) proposes npm and GitHub Actions updates
weekly, with minor and patch updates grouped and a cooldown on new releases.
Every third-party action in `.github/workflows` is pinned to a commit SHA, and
`.github/workflows/secret-scan.yml` runs gitleaks over the full history on every
pull request and push to `main`. GitHub-native secret scanning and push protection
depend on the repository's visibility and owner (free for public repositories).
[docs/SUPPLY-CHAIN.md](SUPPLY-CHAIN.md) explains each piece, how to run the scan
locally, and the repository settings only the owner can turn on;
[SECURITY.md](../SECURITY.md) says how to report a vulnerability.

Production build/start require a valid `AUTH_URL` and `AUTH_SECRET`; production
startup fails closed if they are missing. Configure credentials separately for
live sign-in. `pnpm start` listens on port 3100. For another production port,
use `pnpm exec next start --port N` with matching canonical auth settings.
This project uses the standard Next.js Node server; a packaged deployment must
include its production dependencies, build output, static assets, and configured
private persistent storage.
Require HTTPS and configure the canonical origin and proxy before deployment.
No deployment automation or scheduled jobs are included, and nothing here
publishes or deploys the portal.

Focused tests check the original route lists and SHA-256 hashes, allowed
supporting endpoints, scoped navigation/search/assistant tools, theme assets,
and unauthenticated page protection. `extraction-manifest.json` records the
source commit and coverage baseline without requiring access to the source;
`standaloneHashes` records intentional tenant-routing, account-boundary,
report-scoping, transport and diagnostic changes, and the corrected links, labels
and user agent that still named the original repository, separately from the unchanged
source baseline.
Local checks cannot certify tenant permissions, data accuracy, external CLI
enrollment, or live writes without fresh credentials and explicit operator
configuration.

## Operator diagnostics and report sorting

Consolidated inventory resource drilldowns support keyboard-accessible sorting
by resource, environment, region, owner/creator, Managed Environment state,
reported usage, and creation date. Sorting applies to **all matching loaded
records before pagination**, not just the visible page; changing the sort resets
to page one. Missing/inapplicable values and invalid dates sort last in either
direction. CSV and JSON exports follow the same order and retain applied
filters, sort metadata, tenant, retrieval time, and partial-coverage information.
Sorting is local to the report view and is not included in filter links.
Resource consent and interactive MFA challenges remain distinct from portal
session expiry; completing a resource challenge does not require automatically
signing out of the portal.

`/api/auth/check` remains a minimal **liveness** response for signed-out callers,
non-admin users, or when `ENABLE_DEBUG_ENDPOINTS` is not `1`. Admin diagnostics
are uncached and distinguish Redis configuration, runtime enablement, current
connection readiness, and a connection observed earlier in this process.
These are passive observations, not connectivity probes or persistence tests;
even a ready connection does not prove an individual operation succeeded. For a
real reachability and authorization check of Redis, Cosmos DB and the local data
directories, an administrator uses the **Storage and durability** panel or
`GET /api/admin/storage-health` described in [STORAGE.md](STORAGE.md).
Production fallback and development's disabled Redis mode are labeled explicitly.
Cookie names/diagnostic hints are limited to this app's namespace (including
session chunks), never cookie values or other applications' cookies. A legitimate
active-tenant `__Host-` cookie is not mistaken for broken auth configuration;
recovery guidance never recommends clearing all browser cookies.

**Setup verification** (`/multi-tenant/admin/setup-verification`, administrators
only, linked from **Tenants & roles**) turns "configured" into "verified" with
read-only evidence. On request it checks, with the signed-in administrator's own
delegated tokens, sign-in and tenant binding, token acquisition and one minimal
read per Microsoft service (Graph, PowerApps Service, Power Platform API, Flow
Service, Azure Resource Manager, Dataverse), Copilot credit report readiness
(token and administrator role only: it never submits a report), setting presence
and storage health. Each result says whether it passed, needs consent, needs MFA,
needs a role, is unavailable, is not configured or was not run, with who can fix
it and what to do next, and there is a copyable summary with no tokens, IDs, names
or hosts. `POST /api/admin/setup-verification` is rate limited (one run at a time,
one per administrator and tenant every 15 seconds), needs the CSRF token, and
refuses signed-out callers (401) and any role without `rbac.manage` (403) before a
token is requested. A selected secondary tenant is never checked with the signed-in
organization's tokens. The automated checks are tested against fixtures only; the
manual steps, risk classes and a results table for each feature area are in
[LIVE-ACCEPTANCE.md](LIVE-ACCEPTANCE.md), which also states plainly that nothing in
it has been executed against a live tenant by the automation.

The shared Microsoft API retry helper respects numeric and HTTP-date
`Retry-After` windows. If the provider's wait exceeds the helper's configured
retry budget (60 seconds by default), it returns the throttling/error response
with its body and header instead of retrying early. A zero-second window is
honored, and leaving a report cancels retry waits through its existing signal.
This does not grant permissions, retry non-idempotent credit submissions, or
replace unavailable provider data.

## Session recovery and unreadable states

An expired portal session recovers the same way on every page: one shared
recovery clears this app's stale cookies, signs in again (often silently through
the existing Microsoft session), and returns to the page you were on. The
environments drilldowns, Power Automate flows, threat protection, and
cross-tenant report pages used to send the browser straight to the
`/api/auth/signin` URL, which this app redirects to the home page and which
raced the global recovery, or to `/api/auth/signout`, which opens the "Are you
sure you want to sign out?" page whose button ends the whole Microsoft session.
A 401 that carries a consent or interactive-authentication flag is a resource
gap that signing in to the portal again cannot fix, so it shows that message
instead of restarting sign-in or showing the raw `reauth_required` code.

A value that could not be read is never shown as a healthy one. The agents modal
shows an agent's quarantine state as **Unknown** (with no on/off switch) when the
read failed or Copilot Studio does not track the agent, instead of "Active". The
Dataverse auditing and environment-variables modals report the failed request
instead of "0 records".

### Why you cannot see something

Gated and unavailable states on the home page checks, Admin activity, Alerts,
Tenant drift, Pay-as-you-go guardrails, Copilot Studio agents, inventory
reports, and human review requests share one presentation. It gives a plain
title, the cause, who can fix it (you, your portal administrator, your Entra
administrator, or your portal operator), and one next action: **Sign in again**
(the shared recovery above, which returns you to the page), **Copy a request for
your admin** (text only, copied to your clipboard; nothing is sent), **Try
again**, or **Open the permissions guide** at the matching section of
[When something is unavailable to you](power-platform-api-permissions.md#when-something-is-unavailable-to-you).

The cause is read from what the server reports, never guessed from a status
code. A 403 is called a missing portal role only when the response names the
portal permission the server checked (`requiredPermission`); a bare 403, such as
an unregistered tenant or a Microsoft refusal, keeps the page's own message.
Consent, an extra sign-in step and an expired session come from the existing 401
contract (`consentRequired`, `interactionRequired`, `reason`). Messages carry only
static permission, role and scope names, never tenant IDs, user names, host
names, tokens or raw Microsoft errors, and they grant nothing: the server stays
the authority for every request.

Tenant drift, Pay-as-you-go guardrails, Alerts, and Admin activity read portal
storage (Cosmos DB, Redis or the local data files). When that storage cannot be
read, the API answers `503` with `code: "storage_unavailable"` and the page says
storage is unavailable, instead of an empty list, "no baseline", "no guardrails",
"alerts are off", or "not installed". Only portal administrators also receive the
reason code from the storage health panel; everyone else learns that storage is
unavailable and nothing more. A store that answers but is empty still reads as
no data, and a missing Cosmos DB configuration still reads as not set up.
Scheduled alert runs and the guardrail enforcement sweep keep their fail-closed
behavior.

Adaptive cards in the agent component list are shown as JSON on the page.
Embedding the Adaptive Cards designer is not possible because the portal's
Content-Security-Policy blocks third-party frames, and putting card content in a
third-party link discloses it, so the designer is an explicit link that says it
sends the card JSON.

Environment storage trend history is kept per signed-in tenant, so one tenant
never reads or overwrites another tenant's snapshots (see
`PORTAL_STORAGE_HISTORY_DIR` in the environment reference). History written
before this change cannot be attributed to a tenant and is not read.

## Readiness validation evidence and remaining gates

The local readiness run passed **197 tests in 23 files**, `pnpm typecheck`,
`pnpm lint` (143 existing warnings, zero errors), and an isolated production
`pnpm build`. Historical extraction/theme hashes remain unchanged; intentional
standalone source repairs are recorded separately.

The subsequent bounded operator-improvement pass passed **213 tests in 25
files**, typecheck, lint (the same 143 warnings, zero errors), and the isolated
production build. An isolated Edge component fixture verified sorting across
pages, keyboard controls, ordered CSV/JSON exports with coverage metadata,
and desktop/mobile accessibility (zero automated WCAG violations or uncaught
errors). Signed-out production checks confirmed minimal uncached diagnostics,
all three consolidated APIs denying access, cross-origin recovery rejection,
nonce CSP/security headers, and mobile sign-in redirects. Integration clients
and telemetry were disabled for this production check; the original development
listener stayed responsive and the helper was stopped. Existing build-time
`DYNAMIC_SERVER_USAGE` diagnostics and Node `DEP0205` deprecation warnings remain;
the build completed successfully. These checks do not resolve the live gates below.

The next pass (session recovery, unreadable states, and tenant-scoped storage
history, described above) passed **289 tests in 33 files**, typecheck, lint (131
warnings, zero errors; the 12 fewer warnings come from the files it replaced),
and the isolated production build. A signed-out isolated production server
returned 401 for the storage history API, kept the minimal `/api/auth/check`
liveness response, sent nonce CSP and security headers (no `frame-src`, so
`default-src 'self'` applies to frames), and rejected a cross-origin
force-signout with 403; the helper server was stopped afterward. These are
fixture and negative-access checks: no signed-in modal, recovery redirect, or
storage write was exercised against a live tenant.

The storage durability and health pass (see [STORAGE.md](STORAGE.md)) passed
**455 tests (5 skipped: the Redis integration tests, which need a real Redis) in
48 files**, typecheck, lint (131 warnings, zero errors, unchanged), and the
production build; the same commands passed on the Ubuntu CI runner. A signed-out isolated production server returned 401 for
`GET /api/admin/storage-health` (with and without `?refresh=1`), 405 for `POST`,
and the minimal `/api/auth/check` liveness response; the helper server was
stopped afterward. The panel was rendered from fixture reports (healthy, needs
attention, action needed) in Edge headless, light and dark, at desktop and
375 px widths, with zero automated WCAG 2.0/2.1 A and AA violations and no
horizontal overflow. These are fixture and negative-access checks: locally,
nothing contacted a real Redis, a Cosmos DB account or any Azure resource, and no
signed-in administrator page was exercised against a live tenant. Local tests use
an in-process fake Redis client and a Cosmos DB SDK fixture; the real-Redis
integration test (6 tests: probe, canary cleanup, session restart durability with
its 24 hour TTL and sign-out, unreachable server, password-protected server) runs
only in the `Redis integration` GitHub Actions workflow, where it passed against a
`redis:7-alpine` service container. Its first run exposed a classification bug that
the fake could not (node-redis error classes do not set `name`), which is fixed
and covered by a unit test.

An isolated production server without live integration credentials exercised
all **366 explicitly exported non-auth API methods**: 364 returned 401, the
disabled Copilot debug GET returned 404, and the POST-only guardrail evaluator's
GET returned 405. All **65 Power Platform pages** returned a streamed sign-in
redirect, also confirmed in an isolated Edge browser. Recovery POSTs rejected
cross-origin forwarding, CSRF/auth cookies remained namespaced, production
security headers/nonces were checked, and the limiter returned 429 with
`Retry-After` using isolated test budgets. Desktop/mobile setup rendered without
horizontal overflow or console errors. Browser off-origin requests were
intercepted for safety; telemetry ingestion was not live tested.

Repairs cover Dataverse debug token disclosure, unsafe continuation URLs,
malformed upstream success responses, cross-portal cookie/CSRF isolation,
canonical-origin recovery, signature-bound logout cleanup, registry
corruption/permission-error handling, and optional telemetry's blocked remote
configuration/deprecated unload hooks. The existing page design was preserved.

These are **local contract and negative-access results, not full live acceptance**.
Remaining gates, in priority order:

1. **High, live acceptance:** an authorized operator must configure the dedicated
   registration and minimal feature permissions, complete consent/MFA in the
   intended organization, then verify real sign-in/account switching/refresh,
   account-scoped tenant persistence, inventory/environments/agents, consolidated
   and specialized report data/exports, and Copilot Credit
   submit/status/resume/download/coverage against actual provider results.
   Settings, approvals, governance/provider writes, assistant inference, and the
   enrolled Managed Apps worker/deploy remain unverified live; exercise writes
   only in an explicitly approved disposable environment.
2. **High, production operation:** verify Redis/Cosmos connectivity, roles,
   restart persistence, callback delivery, audit retention and failure alerts.
   The **Storage and durability** panel now reports reachability, authorization
   and the durability of each store, and its probes are tested against a real
   Redis in CI and against a Cosmos DB SDK fixture; live Entra-authenticated Redis
   and Cosmos DB, restart persistence on the real deployment, and audit retention
   remain operator acceptance steps (see the restart procedure in
   [STORAGE.md](STORAGE.md)). Local development bypasses Redis; the production
   build observed Redis `ENOTFOUND` fallback warnings, not a healthy durable
   backend. Do not treat startup presence checks as health checks or deploy
   multiple file-store writers.

**Fresh installation is no longer a gate.** The CI workflow runs
`pnpm install --frozen-lockfile`, typecheck, lint (zero errors), the full test
suite and the production build from a fresh checkout on Ubuntu, with no
credentials, installing from the public npm registry. A fresh Windows clone
passed the same commands with no `node_modules`, `.env.local` or `.npmrc`
(installed through an organization package mirror because the author's network
blocked `registry.npmjs.org`). Not verified: macOS, or a network that blocks the
public registry without a mirror. An earlier secret-free source-copy build using
an existing dependency junction failed because the cross-drive junction could
not be resolved by the bundlers; the in-folder isolated production build passed.

No cloud permissions, tenant resources, consent grants, or deployments were
changed. This folder remains independent of the original source repository.

## Admin activity, alerts, and tenant posture

Three additions build on data the portal already collects. None of them adds a
Microsoft API permission, consent grant, or app-only identity.

**Admin activity** (`/power-platform/governance/admin-activity`, Governance &
audit > Audit & alerts) shows the portal's own sensitive-action audit trail:
who changed what, when, from which address, and whether it succeeded. Filter by
time range, actor, result, or target; use **Before an incident** to see what
changed in the hours leading up to a given time; search and export the loaded
rows. Requires the Portal Operator or Admin role (`audit.view`) and Cosmos DB
(`COSMOS_DB_ENDPOINT`); without Cosmos the page says so instead of showing an
empty trail. Results are tenant-scoped and loaded 50 at a time, and totals and
exports cover only the loaded records. **Change freeze windows** can be declared
and removed on the same page (writes need `portal.write` and are audited).
Windows **do not block changes**: an action taken inside one is flagged as an
override in the activity trail. Windows from `CHANGE_FREEZE_WINDOWS_JSON` are
configuration-managed and cannot be removed in the UI. Without Cosmos, declared
windows live in memory and are lost on restart. Removal can only ever delete a
window document, never an audit record.

**Needs attention** (the tenant posture strip) is at the top of the home page. It lists what needs
attention (high-severity drift, capacity at or above 85%, failed admin actions,
change-freeze overrides, pending human review requests, unmanaged production or default
environments, and a missing drift snapshot or baseline), shows the three most serious
rows first with **Show all N** for the rest, and offers a compact **At a glance** row of figures
for environments, capacity, drift, human review requests, and admin activity. Each check is a
separate request (`GET /api/power-platform/posture/[signal]` with `environments`, `capacity`,
`drift`, `review`, or `activity`), so each figure and row appears as soon as its check answers
instead of waiting for the slowest. `GET /api/power-platform/posture` still returns all five in
one response. A check that cannot run is never shown as zero: **At a glance** collapses all of
them into one line, "N checks unavailable: why?", and the reasons (with who can fix each one;
see [Why you cannot see something](#why-you-cannot-see-something)) are one click away. When the
cause is missing admin consent, the strip also offers one **Fix access** action that opens
Tenants & roles (`/multi-tenant/admin`, where portal administrators manage tenants and see the
consent link); when the cause is an expired session or an extra sign-in step, **Fix access** runs
the shared sign-in recovery and returns you to the home page. The strip says "Nothing needs
attention" only when all five checks ran; otherwise it reads "No issues found in N of 5 checks; M
could not run." While checks are still arriving it says how many have finished. Environments and
capacity use your delegated token and are cached for five minutes. Drift reads
the **latest stored snapshot** and never triggers a live collection, so it is
only as current as the last time someone opened the drift report.

**Alerts** (`/power-platform/governance/alerts`, Governance & audit > Audit & alerts) sends a Teams or webhook
notification for drift, failed admin actions, and pending reviews. It is off for
every tenant until an operator turns it on, and does nothing without a webhook.

- Configure the destination in the environment, never in the UI:
  `PORTAL360_ALERT_WEBHOOK_URL` (HTTPS, a public DNS name on `webhook.office.com`,
  `logic.azure.com`, `powerplatform.com`, or `hooks.slack.com`, or a domain you add
  to `PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS`), and optionally
  `PORTAL360_ALERT_WEBHOOK_FORMAT` (`teams` Adaptive Card, the default, or
  `generic` JSON). The full URL is a secret and is never shown or logged.
- Schedule `POST /api/power-platform/alerts/run` with the `PORTAL360_CRON_SECRET`
  header (`x-portal360-cron-secret` or a Bearer token) every 15 to 60 minutes.
  It runs every registered tenant that enabled alerts. An admin can also use
  **Run now** and **Send test notification** on the page.
- A scheduled run has no signed-in user and uses **no Microsoft tokens**. It reads
  only portal-owned data: the latest stored drift snapshot, pending human
  reviews, and admin activity. Environment and capacity checks therefore appear
  on the home page only. Scheduled runs do **not** capture new drift snapshots;
  that still requires a signed-in admin.
- Each open alert is sent once, then repeated at the configured interval until it
  clears. A failed delivery is retried on the next run. If a source cannot be
  read, its open alerts are held rather than cleared, so an outage does not cause
  a duplicate notification on recovery. Overlapping runs cannot notify twice.
- Notifications contain counts and fixed text only, never user names or the names
  of portal objects. Each notification and test is recorded in Admin activity.

Local checks cover the contracts above (268 tests in 30 files, typecheck, lint with
the same 143 existing warnings and zero errors, and an isolated production build;
signed-out API calls returned 401 and the new pages produced only the sign-in
redirect). They do not verify live Teams delivery, Cosmos behavior, or tenant data.

## Environment telemetry

`/power-platform/environment-telemetry` (Apps & flows > Run logs & telemetry) shows, for each environment
you can see, whether it sends telemetry to an Application Insights resource and,
if so, the errors and metrics that matter to admins. It is read-only, adds no
environment variables, stores nothing, and uses only your delegated tokens (there
is no app-only path). Queries run as you, so you need Azure access to the
resource (see [permissions](power-platform-api-permissions.md#environment-telemetry)).

**How the destination is found.** No documented or preview Power Platform API,
BAP admin API, or Dataverse table exposes an environment's Data export
destination (checked against the
[Power Platform API reference](https://learn.microsoft.com/rest/api/power-platform/)
and its [change log](https://learn.microsoft.com/power-platform/admin/programmability-whats-new-changed)).
The page therefore degrades in three steps and always says which one applied:

| Step | Source | Confidence |
| --- | --- | --- |
| Configured | Data export packages from the admin center's analytics service (`{geo}.csanalytics.powerplatform.microsoft.com/api/v2/connections`, audience `adminanalytics.powerplatform.microsoft.com`), which also reports per-scenario export state | **Undocumented.** Used by the admin center and the Microsoft Terraform provider. Needs delegated consent this app registration may not have; if the token fails the page says so and falls back. |
| Observed | Azure Resource Graph lists the Application Insights resources you can read; one aggregate query per resource finds which environments appear in it | Documented APIs; the inference is ours. It shows where telemetry arrives, not what is configured, so an absent environment is labeled **Not detected**, never "not configured". At most 25 resources are probed per request. |
| Chosen | You pick a resource for one drilldown | Held in that request only; nothing is saved. |

Not read: canvas app connection strings (stored in the app package, no API) and any
agent-level setting beyond which resource an agent reports to (see
[Flow names](#flow-names-and-per-agent-connections)). Environments are loaded
in groups of at most 60, configured ones first, and the header shows "Loaded N of
M environments".

**What each export lands as** ([Data export](https://learn.microsoft.com/power-platform/admin/set-up-export-application-insights),
managed environments only, 24-hour delivery SLA, not lossless):
Dataverse: `requests`, `dependencies` (`Plugin`, `SDK*`), `exceptions`
([events](https://learn.microsoft.com/power-platform/admin/telemetry-events-dataverse));
Power Automate (preview): `requests` are flow runs, `dependencies` are triggers and
actions ([guide](https://learn.microsoft.com/power-platform/admin/app-insights-cloud-flow));
Copilot Studio environment-level (preview): `dependencies` spans with `gen_ai.*`
dimensions ([guide](https://learn.microsoft.com/microsoft-copilot-studio/advanced-environment-level-agent-telemetry)).
Signals depend on what each environment exports; a missing signal is never shown as zero.

**Views.** The overview has one row per environment (destination and its origin,
status, failed-operation share, Dataverse API p95, last telemetry, export state).
Status is healthy, degraded (at least 5% of 20 or more operations failed, or an
export scenario is not connected), no telemetry, not configured or not detected,
no access, or unavailable. The drilldown adds volume and failures over time with
HTTP 429 throttling, p50/p95/p99 latency, top failing operations (Dataverse API,
flows by name and flow ID, agents), Dataverse exceptions grouped by problem ID, and the
slowest operations and plug-ins, each as a sortable, exportable table.

### Flow names and per-agent connections

Two follow-up reads sit on the drilldown. Both are read-only, run as you, and add
no environment variables. Neither can block the telemetry: each is its own request
that the page makes after (flow names) or only when asked (agent connections).

**Flow names.** Telemetry keys a cloud flow by ID (`customDimensions.resourceId`,
the flow's workflow GUID). After the failing-operations table renders, the page
asks `POST /api/power-platform/environment-telemetry/flow-names` for the names of
at most 25 of those IDs (most failures first). Each name is read with your
delegated Power Automate token (Microsoft Flow Service, `Flows.Read.All`), the same
flow service the Flows pages use: the admin endpoint first, which can read any
flow in the environment, then, if that refuses your account, the flows you own or
share (the endpoint accepts a `$filter` on the flow name, which keeps that read to
a summary). Lookups run four at a time with a 10-second timeout each, and no new
lookup starts after 25 seconds; answers that stay true (a name, no access, not found) are cached per user
for five minutes, and a timeout, throttle, or outage is not cached. The table shows
the name with a shortened ID in its own column; the CSV export carries the name (or
the ID when there is no name) and the full ID. When a name is missing the row keeps
the ID and says why: needs administrator consent, not available to you (no access,
or deleted), not found (the admin endpoint reports it missing), timed out,
throttled, rejected, or failed. Confidence:
**undocumented**. The flow service is reachable through the Power Automate
Management connector but Microsoft does not publish it as a REST API for general
use, so the label is conservative.

**Per-agent connections.** A Copilot Studio agent can report to its own Application
Insights resource through a connection string, separate from the environment's Data
export. Press **Find agent connections** in the drilldown to run
`POST /api/power-platform/environment-telemetry/agent-connections`:

| Step | Source | Confidence |
| --- | --- | --- |
| Agents in the environment | Power Platform inventory (Resource Query, `microsoft.copilotstudio/agents`, delegated `ResourceQuery.Resources.Read`) | Documented |
| Each agent's own setting | `GET {regional Copilot Studio host}/api/botmanagement/2022-01-15/environments/{environment}/bots/{agent}/applicationinsightsconfiguration`, the endpoint the Copilot Studio pages already use (Power Virtual Agents audience) | **Undocumented** |
| Match to a component you can read | One Azure Resource Graph query by instrumentation key and application ID | Documented; your own Azure RBAC decides what is visible |

The connection string and instrumentation key are parsed on the server, matched,
and discarded: the response carries only the agent, a resource name and ARM ID, a
status, and per-source confidence, and nothing is logged beyond a status and short
error code. At most 50 agents are read per request, four at a time with a
10-second timeout each, and no new read starts after 35 seconds; the page says when the list was cut
off or an agent was not read. A complete answer is cached per user for five
minutes (a partial one is not), and **Read again** bypasses it. Every state is
explicit: no setting of its own, no access to the setting, agent not found, setting
read but the resource is not visible to you, a consent gap for the Power Platform
API, Copilot Studio, or Azure Resource Manager, or a source that is unavailable.
This is observed-style evidence of what an agent is set to report to, not proof
that telemetry arrives. **Query** on a row opens the existing "Chosen by you"
drilldown for that resource, in this view only; nothing is saved. That drilldown
uses the environment-level queries (Dataverse requests, flow runs, `InvokeAgent`
spans, exceptions); telemetry an agent writes through its own connection string
lands in other tables such as `customEvents`
([agent-level telemetry](https://learn.microsoft.com/microsoft-copilot-studio/advanced-bot-framework-composer-capture-telemetry)),
so sections can be empty or partial.

**Safety.** Queries come from a fixed catalog; the browser sends only an
environment ID, a preset range (24 hours, 7 days, 30 days), and an optional
component resource ID, all validated. Only aggregates are projected: no message
bodies, tool arguments or results, user names, or e-mail addresses. Exception
messages are truncated with e-mail addresses and GUIDs masked but can still carry
tenant data, so the view is for admins. Results are capped (one extra row is
requested to detect a cut-off list) and well inside the Azure Monitor query limits
of [500,000 rows, 10 minutes, and 5 concurrent queries per user](https://learn.microsoft.com/azure/azure-monitor/fundamentals/service-limits#log-analytics-workspaces).
The two follow-up requests accept only validated GUIDs (an environment ID plus up
to 25 flow IDs, or an environment ID plus a refresh flag), require CSRF, and send
no connection string, key, or query text. Their failures are statuses in the
response, not blank cells, and logs carry only a status and short error code.

KQL was validated read-only against a real component receiving Dataverse and
Copilot Studio environment-level export. The Power Automate queries follow the
documented schema but were not run against flow data, and live use in the portal
needs a signed-in session.

What was and was not verified for the follow-ups: the Flow service shapes (the admin
and user single-flow reads, the `$filter` on the user list, `FlowNotFound` as a 404,
and payload sizes up to about 2 MB per flow) and the Resource Graph `in~` match by
instrumentation key and application ID were checked read-only with the Azure CLI
(statuses, key names, and counts only; nothing kept). Not verified against a live
tenant: the Copilot Studio per-agent setting response (no connection string was
read), the inventory agent query, the 403 answer of the admin flow endpoint for a
non-administrator, and the signed-in page.

## Microsoft Purview

`/power-platform/purview` (Governance) is a read-only view of the Microsoft
Purview **data governance** APIs, run as you: Data Map collections, registered
sources, scans and their last run, scan configuration, asset counts by type and
classification, asset search, lineage, glossary terms, type and classification
definitions (with the Dataverse, Power BI, and Fabric entity types), collection
role assignments, workflows, and the Unified Catalog (governance domains, data
products with data quality score, terms, critical data elements, objectives,
policies, catalog assets, and data estate health). It adds no environment
variables and stores nothing. Microsoft is retiring Purview data governance into
Fabric (maintenance mode through November 12, 2027), and the page says so; Purview
data security and compliance are not read.

- **Accounts.** The tenant endpoint (`api.purview-service.microsoft.com`) is always
  offered; classic accounts come from Azure Resource Graph with your own access,
  or you can type an account name. Only `*.purview.azure.com` and the tenant
  endpoint are ever called. Unified Catalog sections always use the tenant endpoint.
- **Overview tab.** One row per API surface with its status (Available, No access,
  Not provisioned, Unavailable), `api-version`, GA or Preview, and the Purview role
  it needs, exportable as CSV. A role gap or a missing service never blanks the
  page: each section reports its own status.
- **Power Platform link.** Dataverse, Power BI, and Fabric are flagged only where
  Purview itself says so: data source kinds `Dataverse`, `PowerBI`, `Fabric`, and
  `Trident`, and Data Map types whose names start with `dataverse_`, `powerbi_`, or
  `fabric_`. The page does not map Purview assets to portal environments.
- **Access.** Consent for the Azure Purview API, the Purview roles each section
  needs, the full API inventory (built and skipped, GA and preview), and what was
  and was not verified are in
  [permissions](power-platform-api-permissions.md#microsoft-purview). Several
  surfaces are preview versions whose response shapes can change.

## Copilot Credit reporting

Credit Governance at `/power-platform/copilot-studio/credit-governance` follows
Microsoft's [Copilot Credit report tutorial](https://learn.microsoft.com/en-us/power-platform/admin/programmability-tutorial-download-copilot-credit-usage-reports?tabs=power-automate)
and its linked Power Platform REST references (`api-version=2024-10-01`).
Choose **FeatureDetailsPerResource** for resource/feature billed and nonbilled
credits or **BillingDetailsPerEnvironment** for capacity-pack and pay-as-you-go
funding. These classifications are different; the portal does not invent a
reconciliation between their totals or sum allocated capacity as consumption.
Existing billing visuals remain available. Feature analysis counts distinct
environment/resource pairs and applies the high-usage threshold to each report
row independently, as in the tutorial.

The report form defaults to Feature/Summary/CSV for the previous 14 complete
UTC days. Both Daily/Summary and CSV/JSON are supported with explicit inclusive
dates; Daily keeps its date column, while Summary covers the whole requested
period. Microsoft's preview service determines allowed lookback and availability
(currently 30 days); recent results can change with late arrivals/corrections.
The primary tutorial documents JSON and HTTP gzip transfer encoding even though
some generated REST references still describe only gzip CSV.

Submission is asynchronous: HTTP 202 supplies an operation `Location`; HTTP 200
while polling can still mean `Running`. The portal preserves the returned URL,
uses the provider's numeric `Retry-After`, and stops automatic polling when that
header is missing/invalid. Retain the operation URL and use **Resume existing
report** to check it later without creating another job. A rejected/429
submission is never automatically resubmitted. Successful results use the
returned download location, validated against the exact report and trusted API
host. HTTP-decoded CSV/JSON downloads have their corresponding extensions;
legacy raw gzip downloads remain archives. Preview handles both forms and
preserves source decimal text; unsafe chart quantities are not rounded into
misleading totals. Preview limits are 8 MiB for raw gzip, 32 MiB decoded,
50,000 rows, and 256 columns; a preview limit does not remove the download.

PAYG Guardrails imports the feature CSV (or compatible legacy per-agent export),
not the billing-funding report. Both billed/nonbilled columns and actual report
dates are required. Malformed quantities, ambiguous headers, and misaligned CSV
rows fail explicitly. Import/upload time is not consumption time. Undated,
cross-month, or invalid/future coverage cannot enforce current-month budgets;
matched values cover only the supplied dates. Missing environment coverage is
unavailable, not zero. Imports are snapshots, not near-real-time feeds.

Existing Entitlement Insight snapshots and regional agent-billing integrations
remain separate sources, not replacements for these exports. Entitlement
Insight is deprecated in the current official reference, and regional gateway
data is directional; absent coverage/totals remain unreported. Selected-tenant
authorization is enforced before delegated reads/imports, without home-tenant
fallback.

**Live prerequisites:** this public-preview report API requires an authorized
delegated user with Global Administrator, Power Platform Administrator, or
Dynamics 365 Administrator privileges, the app's approved Power Platform
delegated permissions/consent, and portal reporting RBAC. Service principals
and sovereign clouds are unsupported. Local regression/HTTP-transfer checks
verify contracts, not tenant access or live data accuracy. Fresh authorized
submission, status, and download acceptance remains unverified; an operator
must resolve any provider consent or interactive-auth/MFA challenge and complete
that flow. No permissions, roles, cloud resources, or deployment were changed.

## Connector catalog

**Where it is:** Governance & audit → **Connectors & human review**
(`/power-platform/connectors`). The menu entry opens the catalog, and the same
workspace holds Advanced policies, Flow operations, and Human review requests.
The page offers a card **Gallery** (icon, name, publisher, tier as text, the full
description with a "Read full description" control, connector name, Learn link)
and the original **Table**. Search covers name, publisher, description, and the
short connector name. Filters are tier, publisher, and capability (shown only
when the catalog reports capability values). Sorting is best match, name,
publisher, or tier. The gallery shows 48 cards per page and the table 100 rows,
so 1,600+ connectors stay fast; icons load lazily and fall back to an initials
tile when missing or unreachable. **Export CSV** writes every connector that
matches the filters, not only the visible page.

**API:** `GET /api/power-platform/connectors/catalog` reads
`api.powerapps.com/providers/Microsoft.PowerApps/scopes/admin/apis` with the
signed-in user's delegated Power Apps token, falling back to
`.../apis?$filter=environment eq '~Default'` when the admin scope is not enabled.
It follows `nextLink` (or `@odata.nextLink`) page by page, accepting only links on
the same origin and under `/providers/Microsoft.PowerApps/`, bounded to 60 pages,
5,000 connectors, and 50 seconds, and drops duplicates by resource id. The
response carries `total` (unique connectors returned), `complete`,
`partialReason` (`page_cap`, `item_cap`, `time_cap`, `page_failed`, or
`link_rejected`), `pagesFetched`, and `source`. The upstream API reports no total,
so when `complete` is false `total` is a lower bound and the page shows a
partial-results notice. Only a complete catalog is cached (10 minutes, per
caller, gzipped to stay under the 1 MB cache entry limit); `?refresh=1` skips the
cache. A first-page failure is an error, not an empty list: Microsoft's refusal is
a 403 with `code: inventory_forbidden`, anything else a 502 with
`code: inventory_unavailable`, and a missing delegated grant is the usual 401
consent body. The page maps these to the shared access states.

**Not verified:** Microsoft Learn documents only the per-environment Connector
Catalog API (`api.powerplatform.com/connectivity/environments/{environmentId}/connectors`),
which returns `value` with no continuation link. The tenant-wide Power Apps list
is not documented there, so whether it returns a continuation link, and its page
size, could not be confirmed without a live tenant. Missing publisher, tier, and
description stay "Unknown publisher", "Tier not reported", and "No description
reported" instead of being guessed. Tier is the catalog's own classification, not
a license entitlement or a data policy decision, and connector lists can differ
by license, region, environment, and role. Icons come from Microsoft CDN URLs in
`iconUri` (Learn's connector reference serves them from an `azurefd.net` host);
the portal's Content Security Policy already allows any `https:` image source, so
no policy change was needed.

## Solution analysis

`/power-platform/solutions/analyze` analyzes one solution in depth, read-only.
Choose a registered tenant, an environment and a solution from a searchable list
(name, unique name, publisher, version, managed or unmanaged, installed and
modified dates, component count), or upload an export `.zip`. The report has
tabs for **Overview** (metadata, health, what was and was not analyzed),
**Apps** (Power Apps version fields, last published versus last modified, preview
flags, layout, theme palette and color contrast), **Formulas**, **Performance**,
**Environment variables and connections**, **Flows**, **Components** (counts and
missing dependencies) and **Recommendations**. Findings can be filtered by
severity, category, rule and component, and each expands to its explanation,
location, recommendation and Microsoft Learn link. Downloads are PDF, Markdown,
HTML and JSON, plus a findings CSV. Every rule is listed, with its source, in the
[rule catalog](SOLUTION-ANALYSIS-RULES.md).

The analysis extends the solution analyzer that was already in the portal (package
extraction, flow linter, security scan, upload route). Before this change a user
could upload a ZIP or analyze from the Environments page; the canvas parser read
only unpacked `Src/` files and ran a handful of regex rules, there was no engine
version, publish date, theme, contrast, environment variable value or
connection-binding analysis, no unified rule catalog or confidence, and the AI
summary ran automatically on every analysis.

**Where each value comes from**

| Shown | Source |
| --- | --- |
| Document version, minimum version to load, structure version, last saved | `Header.json` in the `.msapp`: `DocVersion`, `MinVersionToLoad`, `MSAppStructureVersion`, `LastSavedDateTimeUTC` |
| Originating version, preview or experimental flags, layout, data row limit | `Properties.json`: `OriginatingVersion`, `AppPreviewFlagsKey`, `DocumentLayout*`, `DefaultConnectedDataSourceMaxGetRowsCount` |
| Created-by and client version fields, app version | Dataverse `canvasapp.createdbyclientversion`, `minclientversion`, `appversion` (or the package's canvas app metadata XML) |
| Last published, last modified | `canvasapp.lastpublishtime` and `lastmodifiedtime`; `appmodule.publishedon` and `modifiedon`; `bot.publishedon` and `modifiedon`. Cloud flows show `workflow.modifiedon` and `statecode`, and web resources `webresource.modifiedon`: Dataverse documents no published time for them |
| Solution dates and publisher | `solution.installedon`, `modifiedon`, `createdon`, `publisherid` |
| Environment variables | `environmentvariabledefinition` (type, schema name, display name), `environmentvariablevalue` (current value). A secret variable's value, default and content are never requested |
| Connection bindings | `connectionreference.connectionid` (presence only) and `statecode` |
| Missing dependencies | `RetrieveMissingDependencies`, or `solution.xml` for an upload |
| Formulas, controls, themes, flows, hard-coded values | The package: `Controls/*.json`, `Src/*.json`, `*.fx.yaml`, `*.pa.yaml`, `Themes.json`, `References/DataSources.json`, flow definition JSON |

"Modified after last publish" is shown only when both timestamps were read and
differ by more than a minute. Microsoft Learn does not publish a "current"
document or client version, so no app is called old by number: the fields are
shown as stored, with a link to the released versions page for comparison.

**Calls made (all read-only, with the signed-in user's delegated token, redirects
refused, on the organization URL found by fresh environment discovery for the
selected tenant, never a URL from the browser)**

| Call | Purpose |
| --- | --- |
| `GET solutions`, `solutions(<id>)`, `solutioncomponents` (with a FetchXML aggregate for counts) | List and describe solutions, patches, staged upgrade, component types |
| `GET RetrieveMissingDependencies(SolutionUniqueName='<name>')` | Missing dependencies |
| `GET canvasapps`, `appmodules`, `workflows`, `bots`, `webresourceset` (by component ID, no web resource content) | Version and timestamp columns |
| `GET environmentvariabledefinitions`, `environmentvariablevalues`, `connectionreferences` (by ID) | Variables and connection bindings |
| `POST ExportSolutionAsync` (`Managed: false`), `GET asyncoperations(<id>)`, `POST DownloadSolutionExportData` | Optional package export for an unmanaged solution. Creates an export job; changes nothing in the solution |

Nothing is created, updated, published, imported or deleted. An installed managed
solution cannot be exported, so for it only Dataverse metadata is analyzed and
the coverage table says why. A failed or refused export, or a package that cannot
be read, also degrades to a labeled metadata-only report instead of failing.

**Routes**

- `GET /api/power-platform/solutions/analyze/catalog?tenantId=&environmentId=`
  lists solutions.
- `POST /api/power-platform/solutions/analyze/run` streams progress and the
  result as newline-delimited JSON. Aborting the request cancels the run.
- `POST /api/power-platform/solutions/analyze/ai` is the optional AI summary.
- `POST /api/power-platform/solutions/analyze/upload` analyzes an uploaded ZIP,
  and `POST /api/power-platform/solutions/analyze` still analyzes from the
  Environments page. Both are now deterministic only.

Order of checks: session, CSRF, portal permission `portal.read`, request
validation, tenant authorization (`authorizeTenant`), then one run at a time per
user and tenant (in memory on each instance, so best effort across instances).
The proxy rate limit applies to all of them. An unreadable solution and a missing
one return the same response. A selected tenant that cannot use delegated
Dataverse access fails with an explicit message and is never replaced by the home
tenant. Errors use the shared access states and never carry upstream text.

**Limits on untrusted packages**

| Limit | Value |
| --- | --- |
| Archive size | 100 MB (upload and export); a nested `.msapp` 64 MB |
| Entries | 25,000 per solution, 10,000 per `.msapp`; extra entries are skipped and the report is labeled partial |
| Decompressed size | 16 MB per entry and 256 MB in total (8 MB and 64 MB for a `.msapp`); enforced on the bytes actually read |
| Compression ratio | An entry of 512 KB or more above 200:1 is skipped as a likely zip bomb |
| Paths | Absolute, drive-letter, `..`, NUL and symlink entries are skipped, never followed. Nothing is written to disk |
| Text and XML | 2 MB per parsed file. XML with a `DOCTYPE` or `ENTITY` is not parsed (no external entities, no expansion). JSON is parsed with a size cap |
| Formulas | Scanned in linear time and capped at 50,000 characters; no formula is evaluated. Regular expressions over untrusted text have bounded quantifiers |
| Output | At most 1,500 findings and 25 per rule per app; the omitted count is reported |
| Time | Export wait up to 4 minutes; the whole run 9.5 minutes; every Dataverse read has a deadline |

Solution content is rendered as text everywhere (no raw HTML), HTML exports are
escaped and carry a restrictive Content Security Policy, Markdown is escaped, the
CSV prefixes cells that would run as spreadsheet formulas, and the PDF draws text
only. Secret values are never read, logged, stored or exported: a secret-like
literal in a formula or flow is reported as "secret-like literal found" with its
location only, and URLs, GUIDs and email addresses found in formulas and flows are
reported by kind, not value.

**Optional AI summary.** The deterministic report is complete without it. The
AI step runs only when you select **Generate AI summary** on the Recommendations
tab. The panel shows exactly what will be sent: rule IDs, severities,
confidence, counts and category scores. Component names and short redacted
evidence are opt-in, and raw formulas, flow definitions and the package are never
sent. The server builds the prompt from its own rule catalog, redacts emails,
URLs, IDs, tokens and secret-like text, and caps the size. It goes only to the
Azure AI endpoint validated by `src/lib/aiEndpoint.ts` (`AZURE_ENDPOINT`), with
the user's delegated token. With no endpoint it reports "AI is not configured"
and sends nothing; an Entra token is never sent to GitHub Models.

**Retention.** Nothing is stored. The package is held in memory for the request
and dropped, and a run cannot resume after a refresh. The page keeps the report
only in the open tab. Downloads are created in the browser.

**Possible follow-up, not included.** The documented
[Power Apps checker web API](https://learn.microsoft.com/power-platform/alm/checker-api/overview)
could add a solution check, but it uploads the package to a Microsoft service and
is not part of this analysis.

**Not verified.** Everything above ran against fixtures (synthetic packages and a
Dataverse stand-in at the HTTP boundary). The package field names follow the
public Power Apps language tooling schema and could not be checked against a real
tenant's `.msapp` here. The FetchXML component-count aggregate can be refused by
Dataverse on very large environments (counts then show "Not available"). See
[Live acceptance](LIVE-ACCEPTANCE.md#apps-flows-and-dataverse) for the steps to
accept it with a representative solution.

## Consolidated inventory reports

The seven overlapping **Counts and distribution** choices are combined into:

- **Resource Landscape:** total inventory records and primary resources (usage
  telemetry counted separately), distinct types, type composition, reported
  quarantine, creation and usage coverage, and an expandable resource inventory.
- **Environment & Regional Footprint:** environment names, types, groups and
  explicitly known managed state; resource-region and type/region comparisons.
  Resource region and environment region remain separate, not a residency guarantee.
- **Ownership & Maker Activity:** reported-owner and creator distributions with
  resource mix, environment/region reach, recent creation, usage coverage, and
  explicit missing/inapplicable attribution. Flow owner metadata is labeled as a
  creator proxy, not verified current ownership. Missing owners are not proven
  orphaned assets, and missing usage is not inactivity.

All reported `PowerPlatformResources` types are scanned, including newly
observed types, environment records and usage telemetry. Records are deduplicated
by inventory identity; usage timestamps are matched separately without multiplying
resource counts. Ambiguous usage and unresolved environments stay unknown.
Names reported in inventory are retained; otherwise principal IDs stay visible.
No new directory or external data source is implied. Dataverse-only desktop flows
and other specialized reports remain available separately.

Filters cross-filter the loaded scan, and group links open its resource drilldown.
Shareable report/view/filter URLs, full filtered-summary/resource CSV, filtered
JSON snapshots and executed KQL are available. CSV/JSON include coverage metadata;
CSV export is not limited to the visible table page. All seven original report
links resolve to the corresponding consolidated view; their original API endpoints
remain available unchanged for compatibility.

The three new report APIs use the existing inventory-reports route and accept
the authorized `tenant` scope. UI filters are applied after reconciliation, not
passed off as server-side KQL filters. The scan follows continuations, with a
100-second request deadline and a safety bound of 25 pages of up to 1,000 records.
Page-cap, provider-truncated and unreported-completeness responses are prominently
labeled **loaded records only**, never complete tenant totals. Local filtering
cannot recover unloaded data. Provider access or later-page failures fail the
report instead of returning empty or partial-success counts. A 403 requires the
operator to resolve tenant/role/consent access; the portal does not grant it.

The extraction manifest retains original source hashes and separately records
intentional standalone changes: account-native tenant routing, scoped agent and
M365 inventory, actionable consent/MFA/access-denied handling, and the
consolidated inventory catalog, entry/link handling, API dispatch and report
surface. Focused tests cover these changes without altering the source baseline.

## Read-only reads added in a parity review

A review of an earlier private version of the portal found Power Platform and
Copilot Studio data points this portal did not surface, or surfaced wrongly. The
sections below list what was added or corrected. Every item only reads; nothing
here writes to a tenant. All of it was verified against fixtures at the HTTP
boundary and with the repository's own components, and **none of it has run
against a live tenant**. Each section links the matching step in
[Live acceptance](LIVE-ACCEPTANCE.md), and the scopes, tables and roles are in
[API permissions](power-platform-api-permissions.md#read-only-features-added-in-a-parity-review-scopes-tables-and-roles).

### Flow migration readiness

`/power-platform/flows/migration-readiness` (reached from **Power Automate
Flows** and the inventory reports workspace) checks which cloud flows could move
from one environment to another through the supported chain: make the flow
solution-aware, export, import. It reads the source environment's flows (Flow
admin API, with and without solution-aware flows), the solution components that
already contain flows, and the target environment's data policies, then gives each
flow one status: blocked, unknown, ready with manual steps, ready, or out of
scope, with the reasons. Connections never move with a flow, so most flows still
need a person in the target environment. The page never creates, moves, exports
or imports anything. Route: `GET /api/power-platform/flows/migration-readiness`
(authorized tenant scope, per-caller cache, `refresh=true` bypasses it).

### License reclamation

`/power-platform/licensing/reclamation` lists users who hold a premium Power Apps
or Power Automate license and are disabled or show no sign-in for a period you
choose (1 to 730 days, default 90). It reads Microsoft Graph subscribed SKUs for
seat counts, then the holders of each premium SKU with whether the license is
assigned directly or by a group, and the last sign-in where the signed-in
administrator may read it. Each source states its own availability: a failed read
is never shown as "no inactive users", a missing sign-in source removes one column
instead of the report, and a holder list cut short by a page or time limit is
labeled partial and is not cached. Power Apps launch history is **Not connected**
(this portal does not store it) and Power Automate runs are **Not measured**
(there is no documented per-user source), so a recent sign-in is reported as not
determined, not as activity. A candidate is a disabled account or a user with no
sign-in of any kind for longer than the period. Route:
`GET /api/power-platform/licensing/reclamation?days=90`, cached ten minutes per
caller and only when complete. Nothing on the page changes a license.

### Copilot harness upgrade readiness

The agent page shows an estimate of the work to move a standard agent to the
Microsoft Copilot harness. It reduces the agent's Dataverse components to counts
and component names and never returns instructions, topic bodies or knowledge
URLs. The estimate is heuristic and says what it could not parse. Route:
`GET /api/power-platform/copilot-studio/agents/[botId]/upgrade-readiness`.

### Agent conversation analytics

The agent page, the user prompt report and the **Environments** agent panel read
conversations the same way: bounded paged reads on the conversation start time,
active rows only, and a disclosure of how much of the window was read (rows and
pages, the reported total, the reason a read stopped, the oldest conversation
read) so a sample is never presented as the whole period. Quality signals added:
escalated outcome, escalation and fallback rate, unknown-intent turns, signed-in
versus anonymous sessions, tool calls by tool and kind with failures, knowledge
searches with and without results, and system errors by code. Retention text comes
from the recurring transcript bulk delete job when the environment has one. The
user prompt report counts prompts without an Entra ID separately and says when an
environment has no transcript table. A missing **Bot Transcript Viewer** role,
missing table and throttling each get a fixed message, and the upstream body is
never returned or logged. The transcript list route accepts only the documented
columns, a fixed filter grammar and a page size of at most 100, and reports
truncation instead of forwarding a continuation link.

### Flow owners on the Usage page

For Power Automate, `GET /api/power-platform/usage` adds `owners` to the summary
rows when the caller has `portal.read`: the owner of each flow from Power Platform
inventory, with display names from Microsoft Graph (users and service principals).
Every state that is not a resolved name is labeled: name lookup failed, account
not found (probably deleted), no owner recorded, flow not in inventory, lookup
failed, and no flow ID in the row. A lookup problem is shown next to the table and
never fails the usage rows. Only complete lookups are cached (five minutes, per
caller). The table and CSV export gain **Flow owner** and sign-in name columns.

### Power Apps of every type

The **Power Apps** page lists apps of every type (canvas, model-driven, code,
managed, App Builder and any type added later) with a kind badge, a type filter and
counts that never show a failed query as zero, and says when a type could not be
read. The inventory summary counts Power Pages through the correct inventory type
(it previously always showed zero). The inventory explorer gains the **All Power
Apps** report, free-text search, a created-date range, flow trigger connector and
operation fields, and a last-used join that matches both usage resource types.
Connector usage also counts code, managed and App Builder apps.

### Environment variables

The environment variables page reads definitions and values with bounded paging
and never requests the default value or value rows of a Secret variable. If the
value rows cannot be read the page says so instead of showing variables without
values.

### Copilot Credit allocation

The environment allocation view shows that environment's own allocation, the
credits it drew automatically from tenant capacity and the capacity available to
allocate. It previously showed the tenant-wide reserved total as every
environment's allocation. The availability and reserved reads always send an
entitlement filter, because the service returns HTTP 400 without one.

### Corrections to existing reads

- **Environment list:** the shared list requests the linked Dataverse metadata,
  follows continuation links on the Power Platform host only, refuses redirects,
  and reports a failed or partial load with fixed copy and a retry instead of an
  empty list.
- **Billing plans:** the list follows continuation links up to a page limit and says
  when it was cut short; creating a plan no longer returns the upstream error body.
- **Inventory errors:** a failed report read no longer returns the upstream error
  text; a provider 401 is reported as 403 so the browser does not treat it as an
  expired portal session.
- **Agents:** an agent whose quarantine status could not be read is labeled
  "Quarantine status unknown", not Active.
- **DLP impact:** code apps are their own resource type, and the page states which
  app kinds the Power Apps admin list covers.
- **Dataverse organization:** a caller who is not a member of the organization gets
  a fixed reason code.
- **Storage:** a shrinking 30-day growth figure shows a minus sign.

### Dataverse storage causes

The Dataverse consumption view opened from **View tables** on
`/power-platform/dataverse-storage` now starts on a
**Top causes** tab, next to the existing **All tables** tab. It groups the table
list the view already loads into causes an administrator recognizes (audit logs,
system jobs, plug-in trace logs, flow run history, email and attachments, notes,
Copilot Studio conversation transcripts, and others), ranks them by size, and for
each says what the data is, what to do about it in the Power Platform admin center,
and links the matching Microsoft Learn guidance. A table that is not a known cause
stays visible under **Other tables** with its raw name. When only row counts are
available the causes are ranked by rows and the view says that rows are a proxy.
The grouping runs in the browser on data the view already requested, so there is no
new route and no new permission, and the view never deletes anything.

### Not added

The review also found features that write or change state, or that need storage the
portal does not have. They are not part of this portal until a maintainer decides
to take them: flow migration itself, Copilot Credit requests and approvals,
Dataverse storage cleanup with bulk delete and the per-cause age profile, advanced connector policy editing,
environment variable editing, team template editing, and Dataverse security role
assignment on the user access page. Copilot Credit usage reports with history and
the tenant governance report need a persistent job store and are also not added.

The original license is retained in [LICENSE](../LICENSE).
