# Managed App Builder (preview)

Open **Power Platform > Managed App Builder** at
`/power-platform/managed-apps`. Describe a standalone app, generate its source,
review the source and target environment, approve deployment, and launch the
completed app in Microsoft App Player.

This is a Portal 360 orchestration feature, not a Microsoft prompt-generation
management API. Microsoft Managed Apps is in public preview. Its browser SDK
runs **inside the generated app**; the portal uses delegated model inference,
a separately enrolled CLI worker, and the official deployment CLI.

## Supported first release

- React front-end applications with app-local state or localStorage.
- The Managed Apps SDK supplies the signed-in App Player user's identity.
- One enrolled home-tenant member, one worker credential context, and one
  explicitly configured environment. Other portal users and guest accounts are
  denied access to this worker, even if they are portal administrators.
- Source review, explicit deployment approval, a durable app catalog, and launch
  links returned by successful deployments.

This release does not provision connectors, Dataverse tables, custom backends,
new permissions, sharing grants, or infrastructure. Generated UI must label
sample content and unsupported external actions rather than pretend that they
were performed. Existing Managed Apps created outside the worker are not
automatically imported. Generation is not a security review of the app.

**No runtime network-free guarantee is provided.** The model is instructed to
avoid network calls, and the build container has no network, but these do not
restrict browser networking after deployment. Generated code can transmit App
Player identity or app-local data it can access. The portal discloses this
before deployment; review the source and the actual host's runtime policies.
An enforceable browser egress policy is separate work and must be verified with
Microsoft App Player before relying on it. Do not treat the prompt as a security
control.

## Execution and identity boundaries

The flow is:

```text
Signed-in portal user
  -> authenticated, tenant-authorized BFF
  -> delegated Azure OpenAI v1 text generation
  -> durable worker draft (source only)
  -> explicit approval of draft ID + source revision + environment
  -> credential-free, network-disabled build container
  -> enrolled user's Managed Apps CLI creates and deploys the app
  -> persisted deployment result
  -> separate App Player tab
```

The portal checks the current home/selected tenant and resolves the caller's
Entra object ID using delegated Graph `/me` before each worker request. It does
not bind deployment credentials to an email address. The worker separately
checks the signed request scope and its active CLI home-account selection.
Microsoft still enforces the CLI user's environment permissions.

No provider token is sent to the browser or worker by this integration.
Portal-to-worker requests use an application-specific HMAC secret over method,
path, timestamp, caller/environment scope, and body. Use a private HTTPS
endpoint and network restrictions in production. HMAC is not a replacement
for TLS or isolation of the worker's OS credential store.

The worker must run outside the portal's process and service identity.
Generated source cannot select build scripts, dependencies, CLI arguments,
credentials, or deployment scope. The build container receives neither the
portal's credentials nor the worker's CLI cache. See the
[worker installation and recovery runbook](managed-apps-worker.md).

## Portal configuration

Configure these **runtime** settings in the portal's private `.env.local` for
development, or in **App Service > Settings > Environment variables > App
settings** for the target portal slot. An App Service Contributor (or an
equivalent custom role with configuration-write access) must make hosted
configuration changes. Restart the target slot after changes. These values are
not baked into browser bundles.

| Setting | Value and classification | If absent or invalid |
| --- | --- | --- |
| `MANAGED_APPS_WORKER_URL` | Private HTTPS origin of the worker's reverse proxy, with no path/query/userinfo. Non-secret infrastructure configuration. Loopback HTTP is allowed only outside production. | Unset disables worker functionality; invalid values fail closed. |
| `MANAGED_APPS_WORKER_SECRET` | Dedicated 32-byte random secret encoded as 64 hex characters; same value on the worker. **Secret**, use a Key Vault reference in hosted settings. Never reuse the session secret. | Worker calls are refused. |
| `MANAGED_APPS_TENANT_ID` | Enrolled user's home tenant GUID. Must equal the portal home tenant and selected tenant. Non-secret identifier. | Configuration rejected. |
| `MANAGED_APPS_USER_ID` | Enrolled member's Entra object GUID, not email or app-registration ID. Non-secret identifier, private operational context. | Configuration rejected; a different caller gets 403. |
| `MANAGED_APPS_ENVIRONMENT_ID` | Existing Managed Apps-enabled Power Platform environment GUID. Non-secret identifier. | Configuration rejected; the browser cannot override it. |
| `MANAGED_APPS_PLAYER_ORIGIN` | Exact HTTPS origin from the working app's live player URL; no path/query. Non-secret. Do not substitute a wildcard. | Launch results rejected. |
| `MANAGED_APPS_AI_ENDPOINT` | Full `https://<resource>.openai.azure.com/openai/v1/chat/completions` or equivalent `services.ai.azure.com` endpoint. Non-secret. No custom ports/query strings. | With no model, generation is unconfigured; partial/invalid configuration is rejected. |
| `MANAGED_APPS_AI_MODEL` | Existing compatible text model deployment name on that endpoint. Non-secret. | Generation unavailable. |

The generation endpoint uses the existing delegated Cognitive Services token
helper with the documented `https://cognitiveservices.azure.com/.default`
audience for OpenAI v1. The model must support JSON-object response mode.
The operator needs the appropriate inference role on that resource
and the existing delegated consent. The `/me` lookup uses existing Graph user
read consent; no consent-manifest expansion or tenant grant changes are made.
Do not add an API-key or app-only fallback when delegated acquisition is denied.

The worker's own Node, CLI, container image, enrollment, and storage settings
are documented separately in [the worker runbook](managed-apps-worker.md).
Managed Apps enablement alone does not establish permission for
**BYOB/external-artifact deployment**. The target environment must also permit
`AllowExternalArtifactDeployment`; confirm with its administrator before use.
This feature does not enable that setting or grant a role.

Hosted-service entitlement, model consumption, and preview availability remain
subject to the tenant's Microsoft agreements. The SDK's MIT license does not
make those services free. Keep generation prompts free of secrets and live
tenant exports.

Safely confirm setup by opening the builder as the enrolled user: the
configuration panel should report the expected environment and CLI account
selection. This does not establish live deployment permission. Then approve a
nonproduction app-local example and confirm the returned live app opens.
Do not publish network traces, CLI caches, auth state, or signed requests.

### Worker status in the builder

The **Worker and target environment** panel reports one status, and each
status has a different owner and fix:

| Status | Meaning | Who fixes it |
| --- | --- | --- |
| Not configured | None of the six worker settings are present. This is the state of a fresh checkout, and the portal never fakes readiness. | A portal administrator, with the worker's operator. Follow the setup path below. |
| Setup incomplete | Some of the six worker settings are missing (for example, the URL is set but the player origin is not). | A portal administrator. |
| Invalid configuration | All six settings are present, but one fails validation (for example, a secret that is not 64 hexadecimal characters, or a player origin with a path). | A portal administrator. |
| Configured, worker unreachable | The settings are valid, but the portal cannot reach the worker or got an unusable reply (`worker_unavailable`, `invalid_worker_response`, `worker_scope_mismatch`). A submitted write may or may not have completed. | The worker's operator: check the host, reverse proxy, and TLS. |
| Configured, access not authorized | The caller is not the enrolled home-tenant member, or the selected tenant is not the home tenant (`worker_not_enrolled_for_user`, `wrong_tenant`, `worker_access_denied`). Portal roles do not grant access to another owner's worker. | Sign in as the enrolled user, or re-enroll the worker. |
| Reconnection required | The worker is reachable, but its CLI account needs sign-in again. Signing out of the portal does not fix this. | The enrolled operator, on the worker host. |
| Ready | Settings are valid and the worker reports a cached CLI account selection. This is not proof of live deployment permission. | Not applicable. |

"No deployment has been attempted" is shown only for the setup states, where
the portal cannot contact the worker at all.

Setup path:

1. Install and enroll the dedicated worker on its own host
   ([worker runbook](managed-apps-worker.md)) and note its private HTTPS origin.
2. Create the shared secret (64 hexadecimal characters) and configure the same
   value on the worker. Keep it out of `NEXT_PUBLIC_*` settings.
3. Add the six worker settings from the table above to the portal's runtime
   settings (`.env.local` locally, or the target slot's App Service app
   settings with a Key Vault reference for the secret).
4. Restart the portal or the target slot.
5. Open the builder and choose **Refresh configuration and catalog**.

`GET /api/managed-apps/config` includes a `setup` object with the per-area
state (`not_configured`, `incomplete`, `invalid`, or `configured`) for the
worker and for generation. The names of missing or invalid settings are
included only for portal administrators (`canViewSettingNames`); other callers
see the state alone. Setting values, including the worker secret, are never
returned.

See also [environment variables](ENVIRONMENT-VARIABLES.md) and the
[production and persistence guidance](../README.md#feature-prerequisites-and-persistence). Adding these settings does not
authorize a portal deployment, tenant configuration change, or secret rotation.

## API contract

Every endpoint requires a portal session and `portal.write`, plus effective
tenant authorization. Worker-backed requests additionally enforce enrollment.
Mutation requests require the existing CSRF token and origin checks.
Responses use `Cache-Control: private, no-store`.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/managed-apps/config` | Reports `configured`, `generationConfigured`, safe worker status, and a `setup` object (per-area state; setting names for administrators only). Missing or invalid settings return 200 with a setup state, not an error. Never credentials, values, or the worker URL. |
| `GET /api/managed-apps` | Returns `{ apps }` from the worker's bounded catalog. Errors are not empty results. |
| `POST /api/managed-apps` | Accepts `{ requestId, environmentId, prompt }`; request ID and environment are GUIDs, prompt is 10-8,000 characters. Returns a generated, persisted `ready` draft, not a deployment. |
| `GET /api/managed-apps/{id}` | Returns the scoped draft and source as inert JSON/text for review. |
| `POST /api/managed-apps/{id}/deploy` | Accepts `{ revision }`, the reviewed source's SHA-256 revision. Returns 202 for accepted work, not completed deployment. |

Drafts include `id`, `environmentId`, `displayName`, `description`, `status`,
`revision`, timestamps, `appId`, `launchUrl`, and a safe `failureCode`.
Detail responses also include `source`.

Status distinguishes `ready`, `building`, `creating`, `deploying`, `deployed`,
`failed`, and `unknown`. A lost response after a possible provider write is not
safe to retry. Unknown results require operator reconciliation using the
worker runbook. An existing request ID returns its persisted draft rather than
generating another app. A changed prompt must use a new request ID.

Before inference, the BFF obtains a durable, owner-scoped worker claim for the
request ID. Concurrent requests and restarts cannot repeat inference for that
ID, even if the model completes but saving the source fails. Claims do not
expire or automatically retry. `generationClaimed: true` or
`generation_already_started` means to check the saved result, not regenerate.
The `X-Managed-Apps-Generation-Claimed: 1` header also carries this signal on
typed consent responses without replacing their existing authentication body.
The UI only offers same-ID retry before a claim; an ambiguous network failure
blocks that retry too. **Start a new request** is a deliberate, separate action
that may incur another model charge. An unresolved claim is not a successful
app and does not appear as a fabricated catalog result.

Only completed deployments with a valid service-supplied URL on the configured
player origin get a launch link. Generated code is never rendered in an iframe,
`srcDoc`, or a script on the portal origin.

Generation and dispatch attempts are recorded in the portal's audit sink before
paid inference or worker submission. Required audit failures block submission.
Prompts and generated source are not audit details. A failed completion-audit
write does not erase a persisted draft: `auditWarning: true` preserves the known
result. The worker durably records background lifecycle outcomes separately.

## Sources and compatibility

- [Microsoft Managed Apps repository and preview notice](https://github.com/microsoft/Managed-Apps).
- [Official coding-agent workflow](https://github.com/microsoft/Managed-Apps/tree/main/plugins/microsoft-managed-apps).
- [External artifact deployment prerequisites](https://github.com/microsoft/Managed-Apps/tree/main/github-actions#prerequisites).
- [Azure OpenAI v1 chat API](https://learn.microsoft.com/rest/api/microsoft-foundry/azureopenai/chat?view=rest-microsoft-foundry-v1).

The CLI integration is pinned to `0.24.0` and the generated-app runtime SDK to
`0.5.14`. This is not a guarantee that later preview versions have the same
contracts. Treat package upgrades as an integration change and re-exercise
artifact acceptance, delegated identity, and App Player launch in the target
environment.
