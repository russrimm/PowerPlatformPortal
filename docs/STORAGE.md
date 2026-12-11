# Storage, durability and health

This is the one guide to what the portal stores, where, whether it survives a
restart, and how to check. Setup values live in
[ENVIRONMENT-VARIABLES.md](ENVIRONMENT-VARIABLES.md); this page says what to set
and why.

## At a glance

| Store | Holds | Backend | Survives a portal restart | More than one instance | If the backend is lost |
| --- | --- | --- | --- | --- | --- |
| **Sessions** | Sign-in tokens, keyed by session ID | Redis, else process memory | Redis: yes. Memory: no | Redis: shared. Memory: not shared | Everyone signs in again |
| **Rate limits** | Request counts per user and route | Redis, else process memory | Redis: yes. Memory: no | Redis: shared. Memory: per process, so the limit grows with the instance count | Limits reset |
| **Human review requests** | Review requests from Copilot Studio workflows | Redis (production requires it). Memory in development only | Redis: yes | Redis: shared | Reads and writes return an error; there is no memory fallback in production |
| **Saved user settings** | Per-user preferences | Cosmos DB only | Yes | Shared | Reads and saves return an error; there is no local fallback |
| **Audit trail** | Records of privileged actions | Cosmos DB only | Yes | Shared | Privileged actions still succeed but leave no durable record |
| **Drift, guardrail and alert data** | Drift baselines and snapshots, pay-as-you-go guardrails, alert settings | Cosmos DB, else JSON files in `App_Data` | Yes, if the files are on persistent storage | Cosmos: shared. Files: single writer only | Pages read as "no baseline", "no guardrails", alerts off; guardrail enforcement reports an error |
| **Change-freeze windows** | Windows declared in the portal | Cosmos DB (audit container), else process memory | Cosmos: yes. Memory: no | Cosmos: shared | Declared windows are lost. Windows in `CHANGE_FREEZE_WINDOWS_JSON` come from configuration |
| **Tenants and roles** | Registered tenants, per-tenant role overrides, role-change log | JSON files in `App_Data` only | Yes, if the files are on persistent storage | Single writer only | A damaged or unreadable file makes tenant and role lookups fail with an error (it is never treated as empty); restore it from backup. A role change is refused (`503`, `audit_unavailable`) if its log entry cannot be written |
| **Environment storage history** | Daily storage trend snapshots per tenant | JSON files in `PORTAL_STORAGE_HISTORY_DIR` (default: the OS temporary directory) | Only if the directory is persistent | Single writer only | History restarts from empty |
| **Response and token caches** | Short-lived copies of upstream responses and delegated tokens | Process memory (the response cache also uses Redis when available) | No, by design | Per process | Nothing to recover; they refill |

"Single writer only" means exactly one portal process may write the files.
Running several instances against the same files, or on a shared network drive,
is **unsupported**: writes are serialized inside one process only, so concurrent
writers can lose updates. Redis and Cosmos DB do not change this for the file
stores. See [Single-writer file stores](#single-writer-file-stores).

## Store details

### Sessions and rate limits (Redis)

- Sessions use the key `session:<session ID>` with a 24 hour expiry. Without a
  working Redis, tokens live in a process-local map (capped at
  `MAX_MEMORY_STORE_SIZE`, default 500 entries, oldest evicted first). A request
  that reaches a different instance finds no session.
- If Redis fails while a session is being deleted, the delete is remembered and
  retried, so a signed-out session is not revived when Redis returns. In
  production a read error from a connected Redis returns "no session" rather
  than a stale in-memory copy.
- Rate limits use sliding windows in Redis, else a per-process map. The
  in-memory fallback is best effort.
- Redis is bypassed in local development (`NODE_ENV=development`).
- The portal's Redis connection reconnects on its own after an outage. It does
  not make the Redis server itself persistent: if the server restarts without
  persistence enabled, sessions are lost and people sign in again. Choose a
  Redis tier and configuration that matches how much you care about that.

### Human review requests (Redis)

Stored in Redis with a per-tenant cap of 1,000 records. Pending requests expire
after 30 days and completed ones after 7 days. In production a missing or
unreachable Redis is an explicit error. Development and test use process
memory and log a warning.

### Saved settings and audit (Cosmos DB)

- Database: `COSMOS_DB_DATABASE_ID` (default `portal360`).
- Containers and partition keys: `audit-logs` (`/tenantId`), `user-settings`
  (`/userId`). The audit container also holds change-freeze windows. Names can
  be changed with `COSMOS_DB_AUDIT_CONTAINER_ID` and
  `COSMOS_DB_USER_SETTINGS_CONTAINER_ID`.
- Neither container has a time-to-live, so records stay until you remove them.
- The `user-settings` key (`id` and `/userId`) is the user's email for identities
  from the operator tenant (`HOME_TENANT_ID`), so existing settings stay readable,
  and `<tenant-guid>:<object-id>` for identities from any other tenant, because
  the same email asserted by another tenant is not the same person.
- Audit writes are best effort by default: a failed write is logged and the
  originating action still succeeds. Routes that call Microsoft or change
  security-relevant state mark their record as required: the response then
  reports `auditRecorded: false` (the change already happened), or the change is
  refused when it has not happened yet (role changes, see
  [Tenants and roles](#tenants-and-roles-files)). This is why the health panel
  reports audit storage separately and the portal records write failures (see
  [Fallbacks and logs](#fallbacks-and-logs)).

### Drift, guardrail and alert data (Cosmos DB or files)

- Cosmos DB containers `drift-snapshots` (also holds alert settings) and
  `payg-guardrails`, both partitioned by `/tenantId`. Overrides:
  `COSMOS_DB_DRIFT_SNAPSHOTS_CONTAINER_ID`,
  `COSMOS_DB_PAYG_GUARDRAILS_CONTAINER_ID`.
- Retention uses Cosmos time to live: drift snapshots 180 days by default
  (`DRIFT_SNAPSHOT_RETENTION_DAYS`, 30 to 730), guardrail evaluations 180 days
  (`PAYG_EVALUATION_RETENTION_DAYS`, 30 to 730). The approved drift baseline,
  guardrail configuration, credit imports and alert settings never expire. The
  container default TTL is applied only when the portal creates the container;
  change it afterwards in the portal or in your infrastructure as code.
- Without `COSMOS_DB_ENDPOINT` the same data is kept in
  `App_Data/power-platform-drift.json`,
  `App_Data/power-platform-payg-guardrails.json` and
  `App_Data/power-platform-alerts.json` (single writer; the drift file keeps the
  last 50 snapshots per tenant, the guardrail file the last 50 evaluations).
- The KPI snapshot container helpers in `cosmosClient.ts` are not used by this
  standalone portal, so that container is not required or checked.
- When this data cannot be read (Cosmos DB unreachable or not authorized, or a
  data file unreadable), the drift, guardrail, add-on and alert settings APIs
  answer `503` with `code: "storage_unavailable"` and the pages say storage is
  unavailable. They never show an empty list, "no baseline", "no guardrails",
  "alerts are off" or "not installed" for an outage. Portal administrators also
  get the reason code from the health check above; see
  [When something is unavailable to you](power-platform-api-permissions.md#portal-storage-is-unavailable).

### Tenants and roles (files)

`App_Data/tenant-registry.json` and `App_Data/tenant-rbac.json`, plus the
append-only change log `App_Data/tenant-rbac-audit.jsonl`. `App_Data` is under
the portal's working directory. `tenant-rbac.json` holds each assignment's email
lookup key and, once bound, the tenant and object ID of the identity it belongs
to (see [the identity model](rbac-entra-app-roles.md#identity-model)); treat it as
containing user identifiers. Files written before binding existed stay valid and
are bound on first use. These files are atomic (written to a temporary
file and renamed) but single-writer. A file that cannot be read or parsed makes
the registry and role lookups fail with an error; the portal never treats it as
empty and never overwrites it. The change log has no rotation.

**A role change is never made without a record.** A grant, a revoke or a
first-use identity binding writes its change-log entry first and only then
changes `tenant-rbac.json`. If the entry
cannot be written (full or read-only disk, permissions), the change is refused:
nothing changes and the API answers `503` with code `audit_unavailable`
(`changeApplied: false`). A first-use binding that cannot be recorded is simply
not stored; the assignment keeps working unbound for the identities already
allowed to use it, and binds at the next use once the log is writable again. If
the change itself then fails, a follow-up
`grant_failed`, `revoke_failed` or `bind_failed` entry says so. The portal logs one line per
outage (the error class only, never a user, tenant, path or upstream message) and
logs again after a write succeeds. A role change also adds a record to the
portal-wide audit trail (Cosmos DB) after it is made. If that record cannot be
saved the change stands and the response carries `auditRecorded: false`, which
the Tenants & roles page shows. Registering or removing a tenant behaves the
same way. This differs from most other portal actions, whose audit write is best
effort, because the role store owns both writes and can refuse the change.

### Environment storage history (files)

One file per tenant at
`<PORTAL_STORAGE_HISTORY_DIR>/<tenant ID>/storage-history.json`, 90 entries per
environment. When `PORTAL_STORAGE_HISTORY_DIR` is not set the files go to the
operating system's temporary directory, which many hosts clear. **Set it to a
persistent, private directory** if you want history to survive. A tenant only
reads and writes its own directory. An unreadable file returns an error
(HTTP 503) instead of empty history and is not overwritten.

## Setting up durable storage

For a production deployment that should keep its data:

1. **Redis** (durable sessions, shared rate limits, human review). Set either
   `REDIS_URL` (or `AZURE_REDIS_CONNECTION_STRING`) to a `redis://` or
   `rediss://` URL, **or** `AZURE_REDIS_HOST` together with
   `AZURE_REDIS_USE_ENTRA_ID=true` (TLS on port 6380; optionally
   `AZURE_REDIS_USERNAME` and `AZURE_MANAGED_IDENTITY_CLIENT_ID`). A host without
   the Entra flag is ignored and reported as misconfigured.
2. **Cosmos DB** (saved settings, audit, drift/guardrail/alert data). Set
   `COSMOS_DB_ENDPOINT` to the account's `https://` endpoint.
   - **Create the database and the containers yourself, ahead of time**, with the
     partition keys listed above. The runtime identity uses Microsoft Entra ID
     with Cosmos DB's native data-plane roles, and data-plane roles cannot create
     databases or containers. The portal's "create if not exists" call succeeds
     only when the container already exists.
   - Assign the runtime identity the built-in **Cosmos DB Built-in Data
     Contributor** role (`00000000-0000-0000-0000-000000000002`), scoped to the
     account or to the database. It includes `readMetadata` and the item
     read/create/replace/upsert/delete and query actions the portal uses. The
     **Data Reader** role (`...0001`) can read but not save, so settings and
     audit writes would fail.
   - **`readMetadata` is a separate data action from item access.** The Cosmos DB
     SDKs read account, database and container metadata first. An identity
     with no data-plane role at all fails there with HTTP 403 mentioning
     `Microsoft.DocumentDB/databaseAccounts/readMetadata`, before any data is
     touched. The health panel reports this as **Cosmos DB not authorized**
     (reason `forbidden`). If metadata reads pass but item reads fail, it reports
     reason `data_read_denied`.
   - The credential is the host's managed identity when one is present
     (`COSMOS_DB_MANAGED_IDENTITY_CLIENT_ID` selects a user-assigned one),
     otherwise `DefaultAzureCredential`. Role assignments are Cosmos DB resources
     created with an Azure control-plane permission; this portal never creates
     them.
3. **Local files** (tenants and roles, and the Cosmos-less fallbacks). Run **one**
   portal process, and put `App_Data` (the working directory's `App_Data`
   folder) on persistent, access-controlled storage. Set
   `PORTAL_STORAGE_HISTORY_DIR` to a persistent private directory.
4. **Startup policy (optional).** `PORTAL360_REQUIRE_REDIS=1` and
   `PORTAL360_REQUIRE_COSMOS=1` stop the portal from starting without that
   backend configured. They check configuration only, not connectivity. Use the
   health check below for that.
5. **Periodic check (optional).** `PORTAL360_STORAGE_HEALTH_INTERVAL_MIN` (1 to
   1440; unset or `0` is off) runs the health check on that interval inside the
   portal process, so a failure or recovery is logged even when nobody has the
   admin page open. It is off in local development.

## Checking readiness

- **Liveness (public, minimal):** `GET /api/auth/check` returns
  `{ ok: true, timestamp }` to anyone and reveals nothing about storage.
- **Storage readiness (administrators from the operator tenant only):** `GET /api/admin/storage-health`.
  Signed-out callers get 401; any role other than administrator gets 403 before
  any backend is contacted. The same data appears as **Storage and durability**
  at the top of **Tenants & roles** (`/multi-tenant/admin`) with a **Check again**
  button.
- Each backend reports a status, a short reason code, a latency and a check
  time. Nothing in the response contains a connection string, host name, key,
  token, tenant ID, file path or upstream error text.

| Status | Meaning |
| --- | --- |
| `ok` | Reachable, authorized and responding normally |
| `degraded` | Working but slow, throttled, read-only, or storing data somewhere the host may clear |
| `unreachable` | Connection refused, DNS failure, timeout, TLS failure or service error |
| `unauthorized` | Credentials rejected or the identity lacks a permission |
| `misconfigured` | A setting is wrong or required but missing |
| `not-configured` | No setting selects this backend (normal for local development) |

| Reason code | Meaning |
| --- | --- |
| `ok` | Responding normally |
| `slow_response` | Responding, but slowly |
| `not_configured` | No setting selects this backend |
| `disabled_in_development` | Redis is intentionally off in local development |
| `required_but_not_configured` | A startup policy requires it, but it is not configured |
| `entra_flag_missing` | A Redis host is set without `AZURE_REDIS_USE_ENTRA_ID=true` |
| `invalid_url` | The Redis connection string is not a `redis://` or `rediss://` URL |
| `invalid_endpoint` | The Cosmos DB endpoint is not an `https://` URL |
| `connect_failed` | Connection refused or could not be opened |
| `connection_lost` | The connection worked earlier in this process and was lost |
| `timeout` | No answer in time |
| `dns_failure` | The service name could not be resolved |
| `tls_failure` | The secure connection could not be verified |
| `auth_failed` | The credentials were rejected |
| `credential_unavailable` | The runtime identity could not obtain a credential |
| `forbidden` | The identity may not access this resource (for Cosmos DB: no data-plane role, `readMetadata`) |
| `write_denied` | Connected, but a write was refused |
| `data_read_denied` | Metadata is readable but item reads are not |
| `database_not_found` | The configured Cosmos DB database does not exist |
| `container_not_found` | A required Cosmos DB container does not exist |
| `throttled` | The service is throttling requests |
| `service_unavailable` | The service reported an error |
| `canary_failed` | A test value did not read back |
| `backend_unavailable` | The shared store did not answer, so this process used its local fallback |
| `ephemeral_location` | The directory is a location the host may clear |
| `directory_not_writable` | The directory cannot be written |
| `store_file_invalid` | A data file is not valid JSON |
| `store_file_unreadable` | A data file cannot be read |
| `unexpected_error` | The check failed for an unclassified reason |

### What each check does

- **Redis:** connects with the portal's shared client, then writes, reads and
  deletes one key named `p360:health:canary:<random>` that expires after 30
  seconds. That is the same write permission the session store needs.
- **Cosmos DB:** read-only. Reads the database and each container the portal
  uses (`audit`, `user-settings`, `drift-snapshots`, `payg-guardrails`), then
  point-reads a canary item that does not exist; a "not found" answer proves
  read access. It writes nothing, because the audit container also holds
  immutable audit records and writes cost request units.
- **Local directories:** writes, reads and deletes one canary file, and checks
  that each existing data file still parses. A directory that does not exist
  yet is not created.
- **Caching and limits:** results are reused for 30 seconds; **Check again**
  (`?refresh=1`) is honored only when the last result is at least 10 seconds
  old; simultaneous callers share one check; each backend is bounded to 8
  seconds. Repeated requests cannot be used to hammer a backend, and the
  portal's normal per-user rate limit still applies.
- **No new scheduler service.** The optional periodic check uses an in-process
  timer, the same pattern as the existing tenant health timer, and calls the
  service directly.

### What a passing check does not prove

- It does not prove data survives a restart. Use the procedure below.
- It does not show whether the Redis server itself persists across its own
  restarts.
- It does not test Cosmos DB writes. Verify by saving a setting.
- It cannot detect more than one instance sharing the local files.

## Fallbacks and logs

Where a shared store is expected but the portal is using a local fallback, the
panel shows it and the log carries one line per change, not one per request:

```
[Storage] Sessions: the shared store is unavailable (backend_unavailable); sessions are kept in process memory only: lost on restart and not shared across instances. Check Admin > Tenants & roles > Storage and durability.
[Storage] Sessions: the shared store is reachable again.
[Storage] Audit trail: a write failed (forbidden); privileged actions still succeed but leave no durable audit record.
[StorageHealth] Cosmos DB: unauthorized (forbidden). See Admin > Tenants & roles > Storage and durability.
```

These lines contain reason codes only. Token store and rate limiter log lines no
longer include raw Redis error text, because connection errors can embed
credential-bearing URLs.

Data files that cannot be read fail closed: a damaged `tenant-registry.json`,
drift, guardrail or alert file, or a storage-history file produces an error and
is left untouched. It is never presented as "no data" and never overwritten by
the next save.

## Restart durability check

Do this after the first deployment and after any change to Redis, Cosmos DB or
the data directories. It proves what the health panel cannot.

1. Open **Tenants & roles** as an administrator and confirm **Storage and
   durability** shows no `Needs action` rows.
2. **Sessions:** note that you are signed in. Restart the portal process. Reload
   the page. With Redis you are still signed in; without Redis you must sign in
   again (the panel says so).
3. **Saved settings and audit (Cosmos DB):** save a user setting, and perform an
   action that is audited. Restart the portal. Confirm the setting is still
   there and the audit record exists (Cosmos Data Explorer, or the audit
   queries in the portal).
4. **Tenants and roles (files):** add a test tenant registration or role
   override, restart, and confirm it is still listed. Remove it afterwards.
5. **Storage history:** open Environments so a snapshot is recorded, restart,
   and confirm the history is still present (it is not if
   `PORTAL_STORAGE_HISTORY_DIR` is unset and the host cleared its temporary
   directory).
6. **Outage behavior (optional, non-production):** block the portal's access to
   Redis, then confirm the panel and one `[Storage]` log line report the
   fallback, and that restoring access clears it.

Live Cosmos DB durability and Entra-authenticated Redis are **operator
acceptance steps**: this repository's tests use fixtures and a local Redis only
(see [Validation](#validation)).

## Single-writer file stores

`App_Data` (tenants, roles, role-change log, and the Cosmos-less fallbacks) and
`PORTAL_STORAGE_HISTORY_DIR` use plain files.

- Run exactly one portal process against them. Do not scale out, do not run two
  deployment slots against the same directory, and do not place them on a shared
  network drive that several instances mount.
- If you need more than one instance, move to Cosmos DB for the stores that
  support it and treat the tenant registry and role overrides as unsupported for
  multi-instance use until they get shared transactional storage.
- Redis does not make these files safe for concurrent writers.

## Backup and retention

- **Files:** each write replaces the whole file atomically, so a copy taken at
  any instant is a complete JSON file. Copies of several files are not
  consistent with each other; take backups while the portal is stopped if that
  matters. Back up `App_Data` (including `tenant-rbac-audit.jsonl`, which has no
  rotation) and your history directory. Treat them as sensitive: they hold
  tenant IDs, role assignments and capacity figures.
- **Cosmos DB:** retention is the container time to live described above.
  Backup and point-in-time restore are account-level Azure settings that you
  configure outside this portal.
- **Redis:** sessions expire after 24 hours and human review records after 7
  to 30 days; none of it needs backup. Persistence of the Redis server is a
  property of the tier you choose.

## Validation

- Unit tests run the real file stores against temporary directories with a
  simulated restart (modules and in-process caches are discarded), the real
  token store against an in-process **fake** Redis client, and the real health
  probes against that fake and against a **fixture** at the Cosmos DB SDK
  boundary. They check isolation between tenants, restart durability,
  fail-closed behavior, secret-free reports, caching and log-once behavior.
- `tests/unit/redis-integration.test.ts` runs the real client, health probe and
  session store against a **real** `redis-server`. It is skipped unless
  `PORTAL360_TEST_REDIS_URL` points at a loopback Redis. The
  `Redis integration` GitHub Actions workflow runs it against a `redis`
  service container.
- Nothing in the repository contacts a real Cosmos DB account or Azure Cache for
  Redis. Those remain operator acceptance steps; the
  [live acceptance checklist](LIVE-ACCEPTANCE.md#storage-restart-durability-redis-and-cosmos-db)
  has the exact Cosmos DB and Redis steps, and the Setup verification page
  checks reachability and authorization of each backend.
