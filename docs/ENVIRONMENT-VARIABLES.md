# Standalone environment configuration

Start with `.env.example`; every secret and identity must be freshly configured.
Do not copy the source portal's private environment, browser authentication,
tenant data, or runtime directories.

| Area | Settings | Requirement |
| --- | --- | --- |
| Authentication | `AUTH_URL`, `AUTH_SECRET`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | New web app registration and callback URI; signing secret is required for production boot |
| Credential aliases | `AUTH_MICROSOFT_ENTRA_ID_ID` / `AUTH_MICROSOFT_ENTRA_ID_SECRET`, then `AUTH_AZURE_AD_CLIENT_ID` / `AUTH_AZURE_AD_CLIENT_SECRET`, then `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` | Precedence is left to right, independently for ID/secret. OAuth and delegated redemption use the same resolution; configure one consistent pair. |
| Interactive sign-in authority | `AUTH_SIGNIN_TENANT_ID` | Defaults to `organizations` with account discovery/chooser. An explicit organization GUID restricts sign-in; use it for any public or internet-facing deployment. `AZURE_TENANT_ID`, `AUTH_AZURE_AD_TENANT_ID`, and `HOME_TENANT_ID` do not override the verified account's default organization. |
| Operator tenant | `HOME_TENANT_ID` (else `AUTH_AZURE_AD_TENANT_ID`, `AZURE_TENANT_ID`, or an `AUTH_SIGNIN_TENANT_ID` GUID) | The tenant whose identities the unscoped `RBAC_*` lists apply to and which may change the tenant registry. Set it explicitly when sign-in is `organizations`. |
| Cookie isolation | `AUTH_COOKIE_NAMESPACE`, `NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE` | Same unique namespace for this app's authentication, CSRF, and active-tenant cookies; never a secret. Cookies are shared across localhost ports. Legacy unnamespaced auth/tenant cookies are not imported or cleared when a namespace is configured. Rebuild after public-variable changes. |
| RBAC | `RBAC_DEFAULT_ROLE`, `RBAC_ADMIN_GROUPS`, `RBAC_OPERATOR_GROUPS`, `RBAC_VIEWER_GROUPS`, corresponding `RBAC_*_OBJECT_IDS`, `RBAC_*_EMAILS` and `RBAC_*_DOMAINS` | Viewer default; app roles preferred; configure grants deliberately. Lists apply to the operator tenant; scope an entry to another tenant as `<tenant-guid>:<value>`. Prefer object IDs over email for administrators. See [the identity model](rbac-entra-app-roles.md#identity-model). |
| Dataverse application identity | `DATAVERSE_TENANT_ID`, `DATAVERSE_CLIENT_ID`, `DATAVERSE_CLIENT_SECRET` | Optional feature-specific identity; delegated APIs continue to use the signed-in user's access |
| Redis | `REDIS_URL` / `AZURE_REDIS_CONNECTION_STRING`, or `AZURE_REDIS_HOST` and `AZURE_REDIS_USE_ENTRA_ID=true` | Shared tokens/rate limits; mandatory for production human review. Redis is bypassed in development. Entra uses TLS port 6380; optional `AZURE_REDIS_USERNAME` and `AZURE_MANAGED_IDENTITY_CLIENT_ID` select its identity. A host without the Entra flag is ignored and reported as misconfigured. See [STORAGE.md](STORAGE.md). |
| Redis startup policy | `PORTAL360_REQUIRE_REDIS=1` | Fail startup when Redis is not configured. Checks configuration only, not connectivity; use the storage health check for that. |
| Cosmos DB | `COSMOS_DB_ENDPOINT`, `COSMOS_DB_DATABASE_ID`, optional `COSMOS_DB_MANAGED_IDENTITY_CLIENT_ID` | Required for saved user settings and durable audit/drift/PAYG stores. The `https://` account endpoint. The database and the containers must already exist; the runtime identity needs the Cosmos DB built-in **Data Contributor** data-plane role (it includes `readMetadata`). See [STORAGE.md](STORAGE.md). |
| Cosmos container names | `COSMOS_DB_AUDIT_CONTAINER_ID` (`audit-logs`), `COSMOS_DB_USER_SETTINGS_CONTAINER_ID` (`user-settings`), `COSMOS_DB_DRIFT_SNAPSHOTS_CONTAINER_ID` (`drift-snapshots`), `COSMOS_DB_PAYG_GUARDRAILS_CONTAINER_ID` (`payg-guardrails`) | Optional overrides of the default container names; partition keys are `/tenantId`, except `/userId` for user settings. |
| Cosmos startup policy | `PORTAL360_REQUIRE_COSMOS=1` | Require Cosmos configuration at startup. Checks configuration only, not connectivity or permissions. |
| Storage health check | `PORTAL360_STORAGE_HEALTH_INTERVAL_MIN` | Optional. A whole number of minutes from 1 to 1440 runs the storage health check inside the portal process on that interval and logs each backend's status change once. Unset or `0` is off; it never runs in local development. On-demand checks need no setting: `GET /api/admin/storage-health` (administrators from the operator tenant only) and the **Storage and durability** panel on **Tenants & roles**. |
| Human-review connector | `PORTAL360_HITL_CONNECTOR_SECRET` | New private shared connector secret and matching callbacks |
| Scheduled jobs | `PORTAL360_CRON_SECRET` | New random secret (32+ characters) shared with the scheduler. Authorizes `POST /api/power-platform/alerts/run` and the pay-as-you-go guardrail sweep as a non-user caller. Unset means no request is treated as scheduled. |
| Alert notifications | `PORTAL360_ALERT_WEBHOOK_URL`, optional `PORTAL360_ALERT_WEBHOOK_FORMAT` (`teams` or `generic`), optional `PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS` | HTTPS webhook on a public DNS name. Defaults allow `webhook.office.com`, `logic.azure.com`, `powerplatform.com`, and `hooks.slack.com`; the allowed-hosts setting adds comma-separated domains. The URL is a secret: keep it server-side and out of source control. Alerts stay off per tenant until an operator enables them on the Alerts page. |
| Change freeze windows | `CHANGE_FREEZE_WINDOWS_JSON` | Optional JSON array of `{ id, name, start, end, reason? }` windows managed by configuration. They appear on the Admin activity page and cannot be removed there. |
| Assistant, flow and solution analysis, agent review | `AZURE_ENDPOINT`, `AZURE_AI_DEPLOYMENT` | Inference endpoint and model deployment. `AZURE_ENDPOINT` must be an `https` Azure OpenAI, Cognitive Services or Foundry account URL (`*.openai.azure.com`, `*.cognitiveservices.azure.com` or `*.services.ai.azure.com`); no embedded credentials, port, IP address or other host. There is no default endpoint: when it is unset the AI features report "AI is not configured" and send nothing, and no tenant data is mocked. The signed-in user's Entra token is requested only after the host passes this check, and redirects are refused. Optional `GITHUB_AI_PAT` (with `GITHUB_AI_ENDPOINT`, `GITHUB_AI_MODEL`) enables the GitHub Models fallback for agent instruction review; that token is sent only to `models.github.ai` or `models.inference.ai.azure.com`, and an Entra token is never sent to them. |
| Managed Apps generation | `MANAGED_APPS_AI_ENDPOINT`, `MANAGED_APPS_AI_MODEL` | Optional Azure OpenAI v1-compatible generation configuration |
| Managed Apps worker | `MANAGED_APPS_WORKER_URL`, `MANAGED_APPS_WORKER_SECRET`, `MANAGED_APPS_TENANT_ID`, `MANAGED_APPS_USER_ID`, `MANAGED_APPS_ENVIRONMENT_ID`, `MANAGED_APPS_PLAYER_ORIGIN` | Dedicated enrolled worker; see the worker runbook for its separate settings |
| Telemetry | `APPLICATIONINSIGHTS_CONNECTION_STRING`, `AZURE_TELEMETRY_DISABLED` | Optional server/browser telemetry. `next.config.ts` exposes the connection string as `NEXT_PUBLIC_APPLICATIONINSIGHTS_CONNECTION_STRING` at build time; it is not an independent browser override. The `true` disable flag affects server telemetry only. To omit browser telemetry, rebuild with the source connection string empty. Do not send private logs or authentication data. |
| Reverse proxy | `SERVER_ACTIONS_ALLOWED_ORIGINS` | Additional host[:port] values for Server Actions only, not API CSRF exemptions. Set HTTPS and canonical `AUTH_URL`; strip untrusted forwarding headers at the proxy. |
| Build resources | `PORTAL360_BUILD_CPUS`, `PORTAL360_ISOLATED_BUILD` | Optional worker-count control (1–8). Set isolated build to `1` for dedicated `.next-production-check` output without replacing the running dev output. |
| Cosmos retention | `KPI_SNAPSHOT_RETENTION_DAYS` (default 90, clamped to 7–730), `DRIFT_SNAPSHOT_RETENTION_DAYS` (default 180, 30–730), `PAYG_EVALUATION_RETENTION_DAYS` (default 180, 30–730) | Applied as the container's default time to live when the portal creates it. An existing container keeps its current setting, so change it in the portal or infrastructure as code. The approved drift baseline and the guardrail configuration never expire. |
| Storage history | `PORTAL_STORAGE_HISTORY_DIR` | Directory for the environment storage trend files. Defaults to a `power-platform-portal` folder in the operating system's temporary directory, which is cleared on some hosts; set a persistent private directory to keep history. Each tenant's file lives in a subdirectory named for its tenant ID, and a signed-in tenant only reads and writes its own. A file from an earlier layout cannot be attributed to a tenant and is not read. An unreadable file returns an error (HTTP 503) rather than empty history and is never overwritten. The health panel flags the default location as one the host may clear. |
| Cache switches | `PORTAL360_RESPONSE_CACHE=off`, `PORTAL360_DELEGATED_TOKEN_CACHE=off` | Bypass the in-memory response cache or the in-memory delegated-token cache at runtime, for example to rule out stale data while diagnosing. Delegated tokens never leave server memory. |
| In-memory sessions | `MAX_MEMORY_STORE_SIZE` (default 500) | Maximum session token entries kept in process memory (the fallback when Redis is not configured or unreachable) before the oldest is evicted. |
| Token audit log | `PORTAL360_DISABLE_TOKEN_AUDIT_LOG=1` | Stops the one-line `[token-audit]` JSON log of each token acquisition. Leave it unset unless log volume is a problem. |
| Home tenant labels | `HOME_TENANT_DISPLAY_NAME`, `HOME_TENANT_DOMAIN` | Display text for the configured home tenant when no signed-in account supplies one. Labels only; they grant nothing. |
| Issue reports | `NEXT_PUBLIC_GITHUB_ISSUES_REPO` (`owner/repo`) | Where the Report issue button sends people. It opens a prefilled GitHub `issues/new` page that the user reviews and submits under their own account; nothing is transmitted by the portal. The built-in default is this portal's own repository, `russrimm/PowerPlatformPortal`; set this to your own tracker if you run a fork. Public build-time value: rebuild after changing it. |

Keep all secrets server-side. Never place client secrets, signing keys, connector
secrets, worker secrets, or Redis credentials in `NEXT_PUBLIC_*` settings.
Do not enable synthetic authentication or disable authentication to preview
tenant features. Missing external grants must be resolved by an administrator.

For account-native discovery, the app registration must support accounts in any
organizational directory and be admitted/consented in the selected organization.
A tenant-specific registration cannot be made multitenant by changing an
environment variable. The canonical callback URI must still match `AUTH_URL`.
Directory roles and app roles are accepted only from verified identity claims;
neither an admin-looking UPN nor a selected tenant grants PortalAdmin.

Existing sessions without verified issuer/tenant/account binding are rejected
and require one fresh interactive sign-in. Saved tenant preferences are scoped
to the verified organization and account. Delegated tokens, refresh authority,
and response/token caches remain bound to that identity; configured background
application identities are not silently substituted for user access.
Secondary resource scopes retain registration and per-tenant authorization and
fail explicitly where delegated cross-tenant access is unsupported.

The observed Copilot Studio agents consent failure (`AADSTS65001`) concerns
Power Apps Service/BAP environment discovery with
`https://service.powerapps.com/.default` (`user_impersonation`).
The observed M365 agent-flows OBO/PFT exchange failure (`S2S33107`) contains
`AADSTS50076`, requiring interactive Azure MFA/Conditional Access for ARM.
These are different prerequisites, not evidence of a missing admin role.
Follow the safe UI guidance in the intended organization; the portal does not
grant consent, bypass policies, or claim a live authenticated read was verified.

## Persistence and production constraints

[STORAGE.md](STORAGE.md) is the single guide to what is stored where, which
settings make it durable, how to check it, and how to verify a restart. This
section keeps only the constraints that bear on environment settings.

`PORTAL360_REQUIRE_REDIS` and `PORTAL360_REQUIRE_COSMOS` check **configuration
presence only**, not connectivity, permissions, retention, or successful
writes. Use the **Storage and durability** panel on **Tenants & roles** (or
`GET /api/admin/storage-health`, administrators from the operator tenant only) to see whether each
backend is reachable and authorized right now, and the restart procedure in
STORAGE.md to prove data survives. Do not claim durable audit compliance based
on boot success. Token and rate-limit paths fall back to process memory if
Redis fails (lost on restart, not shared across instances) and the portal now
reports that fallback once per change in the log and in the panel; production
human-review operations fail as unavailable without their durable backend.
Development Redis is intentionally disabled.

For Cosmos, provision the database **and the containers** first.
`COSMOS_DB_DATABASE_ID` defaults to `portal360` in code; `.env.example`
explicitly uses `power-platform-portal`. The runtime authenticates with
Microsoft Entra ID and Cosmos DB's native data-plane roles, which cannot create
databases or containers, so a missing container is a configuration problem the
health panel reports (`container_not_found`), not something the runtime repairs.
Assign the runtime identity the built-in Data Contributor role
(`00000000-0000-0000-0000-000000000002`); an identity with no data-plane role
fails the SDK's metadata read with HTTP 403 on
`Microsoft.DocumentDB/databaseAccounts/readMetadata`, shown as
**Cosmos DB not authorized**. Defaults are `audit-logs` (`/tenantId`),
`user-settings` (`/userId`), `drift-snapshots` and `payg-guardrails` (both
`/tenantId`). Their names can be overridden with the corresponding
`COSMOS_DB_*_CONTAINER_ID` settings in `src/lib/cosmos/cosmosClient.ts`.
The credential is the host managed identity when a host identity endpoint is
present, optionally selected with `COSMOS_DB_MANAGED_IDENTITY_CLIENT_ID`;
otherwise it uses `DefaultAzureCredential`. A client secret for interactive
Entra sign-in is not proof of Cosmos access.

Saved settings have no local-memory persistence fallback. Protect and back up
`App_Data` for tenant registrations, role overrides, and file-backed stores.
The registry/RBAC files serialize only within one process: **do not use multiple
writers**, even if Redis and Cosmos are configured. A data file that cannot be
read or parsed fails closed with an error and is never overwritten.

Leave `MULTITENANT_HEALTH_INTERVAL_MIN` unset or `0`: the inherited scheduler's
`/api/multi-tenant/health-refresh` target is not included in this standalone
extraction. No scheduled WebJobs or deployment automation are installed.
Do not set `PORTAL360_CRON_SECRET` unless deliberately enabling an included
scheduled API: PAYG guardrail evaluation can perform real background writes.

`NEXT_PUBLIC_*` values are public build-time settings. Rebuild when changing
the public cookie namespace or browser telemetry; restart after server-side
configuration changes. Never reuse a build containing another deployment's
public endpoints without review. Keep `AUTH_URL`, the browser origin, Web
callback URI, logout-root redirect, and chosen port consistent.
