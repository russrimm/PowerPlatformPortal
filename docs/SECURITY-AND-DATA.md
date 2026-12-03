# Security model, data handling, and responsible use

This page says what the portal does with your tenant's data, what it stores,
and what can leave your tenant boundary. It is written from the code in this
repository. It describes behavior, not a certification or a guarantee. The
software is provided as is under the [MIT license](../LICENSE), without
warranty, and this is an unofficial community project that is not affiliated
with or supported by Microsoft.

To harden a deployment, use [HARDENED-DEPLOYMENT.md](HARDENED-DEPLOYMENT.md).
To report a vulnerability, use [SECURITY.md](../SECURITY.md).

## Responsible use

- Run the portal only against tenants you administer or are explicitly authorized to administer.
- Many pages change real settings (environments, data policies, agents, guardrails). Treat every write as a production change, and use the audit trail and change-freeze features for governance.
- Delegated permissions only work after a tenant administrator has granted consent to your Entra app registration. The portal does not grant consent, bypass Conditional Access, or elevate anyone's access. See [API permissions and app registration](power-platform-api-permissions.md).
- Do not paste tenant data, tokens, or customer data into public issues or pull requests.
- Local checks verify the code's contracts, not live tenant behavior. Confirm results in your own tenant before relying on them.

## Security model in brief

| Topic | Behavior |
| --- | --- |
| Sign-in | Microsoft Entra ID sign-in (OpenID Connect with PKCE) through Auth.js, against a web app registration that you create. The ID token's signature, issuer, audience, and tenant are verified, and personal Microsoft accounts are rejected. |
| Whose permissions | Interactive requests to Microsoft services use the **signed-in user's delegated access tokens**. The portal can only do what that user, your app registration's consented scopes, and your tenant's policies allow. |
| Application identities | Optional and off by default. Two features can act without a signed-in user: tenants registered in app-only mode (the secret is read from Azure Key Vault), and the pay-as-you-go guardrail sweep when it is called with `PORTAL360_CRON_SECRET`. Those use the application's own permissions, not a person's, and audit records mark them. The alert sweep that uses the same secret uses no Microsoft tokens: it reads only portal-owned data. |
| Where tokens live | Delegated tokens stay on the server, in Redis or process memory. The browser holds a session cookie that carries only a session identifier. |
| Session cookie | Signed with `AUTH_SECRET`, `HttpOnly`, `SameSite=Lax`, `Secure` in production, 24 hour lifetime. |
| Request protection | A proxy applies security headers (a nonce-based Content Security Policy, HSTS in production, `frame-ancestors 'none'`), per-user rate limits, and an Origin check plus double-submit token for state-changing requests. |
| Authorization | Portal roles (viewer, operator, admin) gate pages and APIs on top of what Microsoft allows. See [Portal roles and Entra app roles](rbac-entra-app-roles.md). Missing consent or access is shown as such rather than hidden. |
| Debug and test switches | Debug endpoints and the synthetic-authentication test bypass are refused in production. See [Flags that must stay off in production](HARDENED-DEPLOYMENT.md#flags-that-must-stay-off-in-production). |

## What the portal stores

[STORAGE.md](STORAGE.md) is the complete guide to each store, its backend, its retention, and whether it survives a restart. In summary, the portal stores only what you configure it to keep, in infrastructure you control:

| Where | What |
| --- | --- |
| Redis (yours) | Sign-in tokens by session ID (24 hour expiry), rate-limit counters, human-review requests. Without Redis, tokens and counters live in process memory and are lost on restart. |
| Cosmos DB (yours) | Saved user settings, the audit trail of privileged actions, drift baselines and snapshots, pay-as-you-go guardrail settings and evaluations, alert settings. |
| Files in `App_Data` and the storage-history directory (your host) | Registered tenants, per-tenant role overrides and their change log, and per-tenant environment storage trend history. Single writer only. |
| Server logs | Request and error logs, and a one-line `[token-audit]` record for each token acquisition (it can be turned off). Review where your host sends these. |
| The user's browser | Session, CSRF, active-tenant, and theme cookies, plus local storage for interface preferences and a few cached figures: navigation preferences, table settings, flow counts, environment storage history, and environment-group operation history. |

Tenant data fetched from Microsoft services is not copied into a vendor-hosted store. Short-lived response caches live in server memory (and Redis when available). Audit and drift data contain identifiers and names from your tenant, so protect and retain them the way you would any administrative log.

## What can leave your tenant boundary

There is **no vendor telemetry**: the portal's code has no analytics or tracking service, and it sends nothing to its maintainer. A search of the source for analytics, tracking, and error-reporting SDKs found none, and the only telemetry packages are the Azure Monitor and Application Insights SDKs, which send data only to the Application Insights resource whose connection string you set.

Everything the server or browser can send elsewhere is listed here.

| Destination | When | What is sent | Who controls it |
| --- | --- | --- | --- |
| Microsoft Entra ID (`login.microsoftonline.com`) | Sign-in, token refresh, and token exchange | The standard OAuth and OpenID Connect exchanges for your app registration | Always, for sign-in |
| Microsoft service APIs: Microsoft Graph, Power Platform API, Power Apps and Power Automate admin APIs, Dataverse environment URLs, Azure Resource Manager, Azure Monitor and Application Insights query APIs, Microsoft Purview, Microsoft Fabric, and similar | When a page loads data or a user performs an action | A request authenticated with the user's delegated token | Per feature, within the scopes you consented to |
| Application identity token requests (Entra) and Azure Key Vault | Only for app-only tenants and the guardrail sweep, if you configure them | Client-credential token requests; a Key Vault secret read | You |
| Azure OpenAI or Azure AI Foundry endpoint (`AZURE_ENDPOINT`, `MANAGED_APPS_AI_ENDPOINT`) | Only when a user uses the assistant, flow analysis, agent review, solution analysis, or the Managed App Builder, and only if you set the endpoint | The user's prompt and the context the feature needs, such as screen context, flow definitions, or agent instructions. The assistant's prompt also includes the signed-in user's name and email address. A delegated token for that endpoint authenticates the call. | You choose the endpoint and the model |
| GitHub Models (`GITHUB_AI_PAT`, optional `GITHUB_AI_ENDPOINT`) | Only if you set `GITHUB_AI_PAT`; used by agent instruction analysis and agent review | The agent instructions to analyze, authenticated with your token | You |
| Alert webhook (`PORTAL360_ALERT_WEBHOOK_URL`) | Only if you set it and a tenant enables alerts | Alert summaries for that tenant. Destinations are limited to an allowlist of host suffixes that you can extend. | You |
| Human-review callbacks | When a reviewer responds to a human-review request | A callback to the workflow URL supplied with the request, limited to an allowlist of Microsoft host suffixes | Built in |
| Azure Application Insights (`APPLICATIONINSIGHTS_CONNECTION_STRING`) | Only if you set it. Server telemetry is off in local development and with `AZURE_TELEMETRY_DISABLED=true`. | Server: OpenTelemetry request and dependency telemetry. Browser: page views, route changes, request outcomes, exceptions, and custom events, tagged with a hash of the signed-in user rather than the user's name or email. Request headers are not collected and credential headers are scrubbed. | You. The data goes to your own Application Insights resource. |
| Your Redis and Cosmos DB | Only if you configure them | The data described under "What the portal stores" | You |
| Microsoft CDN for connector icons (`connectoricons-prod.azureedge.net`) | When a page that shows connector icons loads | The browser requests public icon images. No tenant data is sent. | Built in |
| Links a user chooses to click | User action only | The browser navigates to Microsoft Learn, an admin center, or GitHub. The **Report issue** button opens a prefilled GitHub issue page that the user reviews and submits under their own account. Nothing is transmitted by the portal. | The user |

The browser's Content Security Policy limits scripts, frames, and network calls (`connect-src`) to the portal's own origin, plus the Application Insights ingestion endpoint if you configured one. Images may load from any HTTPS host, which is how connector icons work.

**AI endpoints.** There is no default AI endpoint. If `AZURE_ENDPOINT` is not set, the assistant and analysis features answer "AI is not configured" and send nothing. When it is set, it must be an `https` Azure OpenAI, Azure AI Services, or Azure AI Foundry account host, which the code checks before it requests any token for it, and AI requests do not follow redirects. `GITHUB_AI_PAT` is sent only to a GitHub Models host. This is the behavior of current code. A build from before the hardening change titled "Send the Entra token only to a validated Azure AI endpoint" fell back to the GitHub Models host `models.inference.ai.azure.com` for flow and solution analysis when `AZURE_ENDPOINT` was unset, so on an older build set `AZURE_ENDPOINT` explicitly.

**The Next.js framework.** The framework's own command-line tools (`next dev`, `next build`) send anonymous usage data to Vercel by default. That is the framework's behavior, not the portal's, and does not occur in the running application. Set `NEXT_TELEMETRY_DISABLED=1` to turn it off (see [Next.js telemetry](https://nextjs.org/telemetry)).

## Privacy note

The portal does not collect data about its users for the project. If you deploy it for others, you are the operator and the party responsible for any personal data it handles: names, email addresses, and identifiers from your directory that appear in pages, in the audit trail, in Application Insights (hashed), and in prompts sent to the AI endpoint you configure. Decide your retention periods (see the retention settings in [ENVIRONMENT-VARIABLES.md](ENVIRONMENT-VARIABLES.md)), tell your users what is recorded, and review your own legal and privacy obligations. This page is not legal advice.

## Sample data in screenshots

Screenshots in this repository come from a development tenant and are examples of the interface, not of any real organization's data. Where they appear in the README or the project page, names and identifiers are blurred or replaced. If you contribute screenshots, use a demo tenant or sample data, and never include tenant IDs, user names, email addresses, tokens, or customer data.
