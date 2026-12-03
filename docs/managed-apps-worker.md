# Managed Apps delegated CLI worker

This opt-in worker connects Portal 360° to **Microsoft Managed Apps CLI 0.24.0**.
It supports standalone front-end applications only: React plus the Managed Apps
runtime SDK's user/app interfaces. It does not create connectors, middle tiers,
databases, environment settings, consent grants, or new authentication flows.

This is a version-pinned integration, not a claim of production acceptance.
Network isolation below applies to compilation only. It does not prevent a
deployed browser app from making external requests or transmitting identity and
local data. The generation prompt and import allowlist are not a runtime egress
policy; the portal requires source review and discloses this before deployment.
The static artifact contract comes from published CLI implementation rather than
a separately supported ZIP-authoring API. A separately approved live acceptance
test is required before production use. No live login, create, deploy, permission
change, or tenant configuration change is part of local validation.

## Identity and prerequisites

- Use Node **24.11.0 or newer**, Git **2.27.0 or newer**, Docker Engine/Desktop
  capable of Linux containers, and this repository's pinned pnpm dependencies.
- Provision a **dedicated OS account, credential store, private data directory,
  and worker for one enrolled user, one home tenant, and one environment**.
  Guest/resource-tenant identities are not supported in this initial release.
  Do not share the account or switch CLI identities while the worker is running.
- An operator must separately install the exact CLI release and enroll its
  delegated interactive session under that OS account. Point the worker at the
  installation's actual JavaScript `bin` entry from the CLI package manifest,
  not `ms.cmd`, a shell command, or an arbitrary executable.
- The operator must verify that the enrolled user's **home account ID** is
  `<user-object-id>.<tenant-id>`. Before create and again before deploy, the
  worker checks `--version` and
  `auth status --non-interactive --json`, requiring `signedIn: true` and the exact
  active home account ID. The same bounded local preflight also runs before an
  HTTP deployment request is accepted. Missing/expired interactive state requires separate
  operator reconnection; the worker never signs in or changes accounts.
- A cached account is **not proof of a valid token or deployment authorization**.
  The service independently enforces permissions when the delegated CLI calls it.
  The target environment needs Managed Apps support, the separately enabled
  **`AllowExternalArtifactDeployment`** setting, and the user's appropriate maker/
  deployment permissions. An environment administrator owns setting changes.
  Do not infer a missing grant or broaden permissions from a generic denial.
- `MS_CLI_CONFIG_DIR` may select a dedicated CLI configuration location. On
  Linux/macOS, separate directories alone do **not** isolate the CLI's shared
  keyring entry; use separate OS accounts/credential-store contexts.

The CLI child environment contains only OS path/profile/keyring essentials,
`MS_CLI_CONFIG_DIR`, and an explicit `NODE_ENV=production`. The latter does not
select app-only authentication. In particular the worker drops `CI` (which selects app-only
authentication in 0.24.0), all `MS_CLI_USE_*` switches, forwarding variables,
`NODE_OPTIONS`, provider credentials, portal secrets, and build variables.
The worker never accepts, reads directly, returns, or logs provider tokens.

For an approved installation under the dedicated account, a scoped Windows
example is:

```powershell
npm.cmd install --prefix C:\ManagedApps\cli --save-exact @microsoft/managed-apps-cli@0.24.0
$env:MANAGED_APPS_CLI_PATH = 'C:\ManagedApps\cli\node_modules\@microsoft\managed-apps-cli\dist\Bin.js'
node $env:MANAGED_APPS_CLI_PATH --version
```

The published 0.24.0 package declares `ms` as `./dist/Bin.js`. Complete delegated
interactive enrollment separately using the official CLI authentication guidance
before starting the worker. The commands above are operator instructions, not
operations performed by the worker or local tests. Keep the installation
lockfile and ACLs under operator control.

## Operator configuration

Set these variables in the **dedicated worker service's private runtime
configuration**, not a browser, generated source, repository, or public CI log.
Portal-side settings are documented in [Managed Apps](managed-apps.md) and
[environment variables](ENVIRONMENT-VARIABLES.md). Configuration is read at
startup; changes require stopping the worker before restarting it.

| Setting | Required value | Classification / failure when absent or invalid |
| --- | --- | --- |
| `MANAGED_APPS_WORKER_SECRET` | 64 hexadecimal characters, shared only with the enrolled portal BFF | Secret; startup fails |
| `MANAGED_APPS_TENANT_ID` | Enrolled user's home-tenant UUID | Scope metadata; startup fails |
| `MANAGED_APPS_USER_ID` | Enrolled member's object UUID in that tenant | Restricted identity metadata; startup fails |
| `MANAGED_APPS_ENVIRONMENT_ID` | Enrolled Managed Apps environment UUID | Scope metadata; startup fails |
| `MANAGED_APPS_ENVIRONMENT_NAME` | Operator-verified display name, 1–160 characters | Scope metadata; startup fails |
| `MANAGED_APPS_PLAYER_ORIGIN` | Exact HTTPS origin, with no trailing slash/path, for service-supplied app launch URLs | Routing configuration; startup fails |
| `MANAGED_APPS_WORKER_DATA_DIR` | Absolute private directory; no commas or line breaks | Restricted app sources/audit; startup fails |
| `MANAGED_APPS_CLI_PATH` | Absolute `.js`, `.mjs`, or `.cjs` CLI entry from the installed **0.24.0** package | Trusted executable configuration; startup fails |
| `MANAGED_APPS_BUILD_IMAGE` | Installed immutable `sha256:<64 hex>` image ID or `repository@sha256:<64 hex>` digest | Trusted build configuration; startup fails; a missing local image fails the build |
| `MANAGED_APPS_WORKER_PORT` | Optional TCP port 1024–65535; default **4319** | Listener configuration |
| `MS_CLI_CONFIG_DIR` | Optional absolute location configured during separate CLI enrollment | Credential-store location; missing usable delegated state blocks writes |

Use restrictive service-manager secret permissions. POSIX data directories must
be `0700`; worker-created files are `0600`. On Windows, restrict the data and
CLI installation directories to the dedicated service account and authorized
operators with NTFS ACLs; POSIX modes do not enforce Windows ACLs. Protect backups
equally. Do not copy another user's CLI cache or reuse portal auth state.

The worker **only binds `127.0.0.1`**, with no public health or configuration
endpoint. Place it behind an operator-managed private HTTPS reverse proxy for a
remote portal. Restrict network access to the BFF, preserve the signed path and
body, enforce request limits, and never expose the loopback HTTP listener through
a public forwarding service. HTTPS and network isolation complement HMAC; they
do not replace it. Do not log request bodies, signatures, or authentication state.

## Preparing the isolated builder

The image manifest and lockfile pin React **19.2.6**, React DOM **19.2.6**,
`@microsoft/managed-apps` **0.5.14**, and esbuild **0.25.0**. The Dockerfile uses
Node **24.14.0**. Image preparation is an explicit operator operation that needs
network access to an npm registry; application builds have no network. No
Microsoft-internal credentials are required: every package in the lockfile
resolves from the public npm registry (`https://registry.npmjs.org`), and each
entry carries the SHA-512 integrity that the npm registry signed for that exact
tarball, so `npm ci` rejects any altered package.

From the repository root, after review and authorization:

```powershell
docker build --tag portal360-managed-apps-build:reviewed tools\managed-apps\build
docker image inspect --format '{{.Id}}' portal360-managed-apps-build:reviewed
```

Set `MANAGED_APPS_BUILD_IMAGE` to the inspected immutable image ID. The worker
uses `--pull never`: it cannot silently fetch a newer image. An operator behind an
internal npm mirror can point `npm` at it with the standard registry settings;
the lockfile's integrity values still apply. Do not pass registry credentials into
an application build container.

Tags, including exact-looking version tags, are rejected. The immutable image
reference is also stored with the worker enrollment. Restarting the same data
directory with another image reference fails closed instead of building an
existing reviewed source with different tools. An approved builder upgrade needs
a new private data directory/enrollment and a new review; preserve and reconcile
the previous directory's records rather than editing its image binding.

Each app build runs the fixed trusted script, not generated scripts, plugins,
`package.json`, or build configuration. Container restrictions include:

- `--network none --read-only --cap-drop ALL`
- `--security-opt no-new-privileges`; a matching nonroot numeric host UID:GID on
  POSIX hosts, or `--user node` on Windows Docker Desktop
- 512 MiB memory, no extra swap, one CPU, 64 processes, 64 MiB temporary filesystem
- Generated `App.tsx` and `styles.css` mounted read-only; only an isolated output
  directory is writable; no worker environment, CLI cache, secret, or Docker socket
- Two-minute deadline and bounded combined stdout/stderr. Failure cleanup targets
  only that attempt's named container, never other containers/images.

On Linux, the worker runs the container with its own effective numeric UID:GID,
for example `--user 2007:3019`, rather than assuming the image's `node` user has
the host's UID. This lets the container read its `0600` source files and write
its `0700` output directory without exposing the private parent or changing
permissions to world-readable/writable. Root UID/GID and unavailable/invalid
POSIX identity values are rejected before any container starts. The container
does not need an `/etc/passwd` entry for that numeric identity. Both worker and
trusted builder entry points set a private `077` umask so newly created build
assets also remain private on POSIX filesystems.

This mapping assumes the local Docker daemon preserves numeric bind-mount
ownership. Rootless/user-namespace-remapped daemons require a separately verified
mapping; do not compensate by broadening source/data directory permissions.
On Windows, Docker Desktop uses the image's `node` account and its filesystem
sharing layer, not a fabricated POSIX UID for the Windows user. Restrictive host
NTFS ACLs and Docker Desktop access to the two private mount directories are
required. Verify read/write access on the operator's selected Docker backend
during acceptance; do not mount the entire worker data directory.

Generated imports are limited to React, its JSX runtime, the SDK `auth`/`app`
entry points, and local styles. Imports resolving elsewhere, dynamic imports,
external CSS imports/resources, and arbitrary generated files fail the build.
The fixed entry calls SDK `getUser()` and renders
`<App user={{ fullName, objectId, tenantId }} />`. This provides host user context,
not browser access to provider tokens. Generated code is bundled, **never
evaluated by the credentialed worker or as a build plugin**; it executes only
as browser application code once deployed. Review generated source before
deployment. The isolation is not a substitute for application-content review.

Output collection permits only bounded regular static files (no symlinks or
hardlinks), at most 100 entries and 20 MiB total. SVG and arbitrary configuration/
script file extensions are excluded. Source and build results remain private;
the worker never serves generated HTML/JavaScript from its own origin.

## Running and verifying the worker

After operator enrollment, image preparation, and private configuration:

```powershell
pnpm.cmd exec tsx tools\managed-apps\main.ts
```

Use a service manager running as the same dedicated account for an installed
deployment. Ensure the worker can read the trusted CLI/package installation and
execute Docker, but generated containers cannot access either. The worker starts
no browser and performs no sign-in. Do not expose the Docker API remotely.

An authorized Portal Managed Apps configuration request checks signed
`GET /v1/config`. It reports only the configured environment ID/name, pinned CLI
version, and cached identity-match state. `signedIn: true` means that the local
CLI version/account guard passed, **not** a successful live service operation.
Safe checks are this response, listener ownership, filesystem ACLs, and static
failure codes—not secret values or authentication cache contents.

### HTTP contract

All routes require the shared versioned HMAC protocol over method, exact path,
timestamp, tenant, user, environment, and body digest. Signatures expire after
60 seconds. Raw body size is bounded before signature verification; JSON parsing
and all operations happen **after** authentication and exact configured-scope
comparison. Errors contain static `error` and `code` fields only.

| Method and path | Behavior |
| --- | --- |
| `GET /v1/config` | Minimal worker information; no secrets |
| `GET /v1/apps` | At most 100 records; excludes source |
| `POST /v1/generation-claims` | `{ requestId }`; durably reserves the request before paid inference; a duplicate claim returns 409 `generation_already_started` |
| `POST /v1/apps` | `{ requestId, source }`; immutable source and digest revision; same ID/source returns existing, different source conflicts |
| `GET /v1/apps/:id` | Detail including the saved source |
| `POST /v1/apps/:id/deploy` | `{ revision }`; verifies the reviewed revision and local identity, persists acceptance, returns `202` with `building`, then runs asynchronously |

The maximum signed request is 512 KiB. There is no mutation retry transport.
Replaying an accepted deployment or an `unknown`/`deployed` record conflicts;
the entire worker allows only one deployment at a time. Failed pre-write builds
(`build_failed`) may retry the same immutable source revision explicitly.
Pre-write identity failures (`cli_signin_required` / `cli_identity_mismatch`) may
retry only after the identity preflight succeeds. Every other failed code is
ineligible; a `failed` status alone never authorizes retry.
At 100 distinct retained request IDs (apps plus unresolved generation claims),
creating new work fails rather than deleting old work. Claims are persisted
before inference, do not expire, and survive restart. A missing draft after a
claim is an unresolved result, not permission to invoke inference again.
Completed source keeps its claim; no automatic retry or claim-clearing endpoint
exists. An operator must reconcile the prior request before deliberately
starting new paid work.

Deploy the updated worker before the BFF that requires generation claims.
Existing state without claims loads as an empty claim set; existing saved app
IDs still cannot claim another generation. Older worker binaries reject the new
state field rather than silently discard claims. Keep state and binary versions
together when preparing a rollback; do not remove claims to bypass this guard.

If the local CLI identity/version preflight fails, deploy returns HTTP **409**
with static `code: cli_signin_required` or `code: cli_identity_mismatch`, records
the failed attempt, and starts no build/provider work. The BFF must only preserve
explicitly allowlisted codes from a bounded worker error body, never worker
messages or CLI output. Each local version/status subprocess has an eight-second
deadline. A session lost after acceptance is still a lifecycle failure visible
on the saved record; the worker rechecks immediately before provider writes.

### Fixed provider workflow

1. Durably audit the preflight and verify local CLI identity. Audit and persist
   `building`; compile in the isolated container.
2. Verify CLI version/active delegated identity; durably audit/persist `creating`.
3. Run the pinned Node CLI with these arguments (no shell):

   ```text
   app create <server-controlled-empty-directory>
     --display-name <reviewed-name> --repo none
     --environment-id <enrolled-environment> --cloud public
     --build-path ./dist --build-command "npm run build"
     --build-entry-point index.html --non-interactive --json
   ```

   CLI create fetches its official template but does not run installation/build.
   The configured build command is metadata only; the worker never executes it.
4. Persist the returned app ID. Validate generated `ms.config.json` against the
   reviewed 0.22.0 common-package schema subset and enrolled environment/repo
   binding. Reject backend/connection metadata. Replace it with the trusted static
   subset; do not execute or package downloaded template scripts.
5. Produce a ZIP containing trusted `ms.config.json`, `manifest.json`, and
   `client/` static assets. Manifest:

   ```json
   {
     "cliVersion": "0.24.0",
     "manifestVersion": "0.0",
     "clientDirectory": "client",
     "hasCustomMiddleTier": false,
     "routes": { "/": { "type": "client", "path": "index.html" } }
   }
   ```

6. Recheck identity, then durably audit/persist `deploying`. Run
   `app deploy --artifact <absolute-zip> --non-interactive --json` in the trusted
   app directory. Never plain `deploy`, `pack`, generated builds, or `--no-wait`.
7. Require the returned app ID and `repoType: none`; validate the
   **service-returned** `appPlayUri` against the exact configured HTTPS origin.
   Do not synthesize a launch address. Persist `deployed` and then its outcome
   audit. Unexpected output, loss of the response, or launch validation failure
   after a write is conservatively `unknown`, never a guessed success.

## Durability and recovery

`state.json` stores the enrolled immutable build image, source, revisions, scope, lifecycle state, and known
service app IDs. Writes use private sibling files, file flush, and atomic rename;
POSIX also flushes the parent directory. On Windows, atomic replacement retries
only `EPERM`, `EACCES`, and `EBUSY`, up to five attempts with 250 ms total backoff.
It never deletes the prior destination to obtain a successful write. Persistent
denials still fail closed as `storage_failed`; fix ACLs or storage health rather
than treating retries as a permission workaround. `audit.jsonl` is private, flushed before
each attempted transition/provider write, and records the owner/environment,
target, attempt ID, outcome, and timestamp without CLI output. Restrict its access
as an audit sink; it is not application console logging. Windows and filesystem/
storage failure semantics still require backups and operator disaster-recovery
testing; this is not a distributed transaction with the provider.

The exclusive `worker.lock` prevents multiple workers sharing the data directory.
Graceful shutdown waits for current work and removes its lock. A crash leaves
the lock deliberately: **do not automatically delete it or start another worker**.
Verify the original process and any owned build process/container have stopped.
Each attempt's private `build-container.json` records its exact Docker container
name so recovery can inspect or stop only that attempt, never a global container
set.
Only then may an authorized operator remove the stale lock and restart.

On restart, interrupted `building`, `creating`, and `deploying` records become
`unknown` with `worker_restarted`; they never resume automatically. Data cannot
be reenrolled to a different owner/tenant/environment. An absent or different
image binding requires operator recovery, not a silent builder upgrade.
Missing/corrupt state with existing files is a recovery problem, not permission
to silently start empty.

| State/failure | Safe recovery |
| --- | --- |
| `failed / build_failed` | Inspect reviewed source and builder availability privately. Explicitly retry the same revision or create a separate reviewed draft; no remote write occurred. |
| `failed / cli_signin_required` | Stop work and reconnect the dedicated delegated CLI through the approved operator flow. Check pinned version and account, then explicitly retry. |
| `failed / cli_identity_mismatch` | Stop the worker. Correct enrollment under the dedicated account; do not switch another active user's CLI session. |
| `unknown / creation_unknown` | Creation may have succeeded before scaffold/output failure. Use the saved service app ID, if present, and native Managed Apps administrative tooling to reconcile the remote record. Never repeat create automatically. |
| `unknown / deployment_unknown` | Upload/deployment may have completed. Inspect the saved app ID and provider state before any separately approved action. API/UI retry is disabled. |
| `unknown / worker_restarted` | Reconcile that attempt in native tooling; connection/process termination does not establish failure. |
| `storage_failed` / worker unavailable | Restore durable storage/audit health first. The worker fails closed. A known deployed state is persisted before post-deploy audit and, where storage permits, retains `deployed` with `failureCode: storage_failed` after audit failure. Reconcile that audit gap; never repeat a confirmed deployment. |

There is deliberately no API to clear unknown states, delete history, import
arbitrary artifacts, or automatically resume provider writes. Keep source,
attempt directories, ZIPs, and audit records for operator reconciliation; no user
work is automatically removed. Monitor disk usage and apply an explicitly
approved backup/retention procedure rather than editing records to bypass the
100-record limit.

## Local verification and remaining acceptance

Use the existing runners without competing with root builds:

```powershell
pnpm.cmd exec vitest run tests\unit\managed-apps-worker.test.ts tests\unit\managed-apps-build.test.ts
pnpm.cmd exec tsc --project tools\managed-apps\tsconfig.json
pnpm.cmd exec eslint tools\managed-apps\*.ts tools\managed-apps\build\build.ts tests\unit\managed-apps-worker.test.ts tests\unit\managed-apps-build.test.ts
```

Fixtures exercise signed loopback HTTP, real durable state/audit, immutable
revisions, exact CLI arguments/environment, uncertain outcomes, restart recovery,
ZIP layout, output limits, and the real esbuild resolver/build script with
fixture package boundaries. CLI and Docker transports are mocked; tests cannot
claim live delegated authorization, Docker isolation on an operator host, service
ZIP acceptance, or a usable deployed application.

Before production, separately authorize and record: Docker UID/ACL behavior,
timeout/container cleanup, private proxy integration, missing/expired sessions,
wrong-user/tenant denial, environment feature/role availability, successful
create/deploy of a benign standalone sample, exact service launch URI, host SDK
user context, and provider reconciliation after an interrupted operation.

## Verified upstream references

- [Microsoft Managed Apps official repository](https://github.com/microsoft/Managed-Apps)
- [CLI 0.24.0 package manifest](https://unpkg.com/@microsoft/managed-apps-cli@0.24.0/package.json)
- [Published configuration schema](https://unpkg.com/@microsoft/managed-apps-common@0.22.0/dist/config/V0/Schema.js)
- [Published static pack manifest type](https://unpkg.com/@microsoft/managed-apps-common@0.22.0/dist/types/PackManifest.d.ts)
- [Create implementation](https://unpkg.com/@microsoft/managed-apps-cli@0.24.0/dist/CreateMaafApp-OY6P6WIY.js)
- [Deploy implementation](https://unpkg.com/@microsoft/managed-apps-cli@0.24.0/dist/DeployMaafApp-VK4MJKVY.js)
- [Auth status implementation](https://unpkg.com/@microsoft/managed-apps-cli@0.24.0/dist/AuthStatus-S3K6JJG6.js)
- [Official external deployment guidance](https://github.com/microsoft/Managed-Apps/blob/c901ecdc45b8295eced0f0e9e6dfca716b554e82/github-actions/agent-skills/architecture.md)
