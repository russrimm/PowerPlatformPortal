# Hardened deployment guide

Use this page when you run the portal for real users. It collects the
deployment choices that reduce risk, and points to the page that owns each
detail instead of repeating it. The software is provided as is under the
[MIT license](../LICENSE). These are recommendations, not a guarantee, and
nothing here has been verified against your environment.

Read [Security model, data handling, and responsible use](SECURITY-AND-DATA.md)
first. Every setting is defined in [ENVIRONMENT-VARIABLES.md](ENVIRONMENT-VARIABLES.md).

## Checklist

1. [Use a dedicated Entra app registration](#entra-app-registration) with only the scopes you need.
2. [Choose single-tenant or multi-tenant sign-in](#single-tenant-or-multi-tenant) deliberately.
3. [Serve only over HTTPS](#https-cookies-and-the-reverse-proxy) behind a reverse proxy or web application firewall.
4. [Generate a strong `AUTH_SECRET`](#signing-secret) and plan its rotation.
5. [Keep test and debug flags off](#flags-that-must-stay-off-in-production).
6. [Keep secrets in Key Vault or a managed identity](#secrets-and-identities), not in files.
7. [Use durable stores](#durable-stores): Redis for sessions, Cosmos DB for settings and audit, one writer for files.
8. [Restrict network exposure](#network-exposure).
9. [Review logs and the audit trail](#logging-and-audit), and [back up](#backups) what you keep.
10. [Keep dependencies current](#dependency-updates), and know the [incident response basics](#incident-response-basics).

## Entra app registration

- Create a **dedicated, single-purpose** web app registration for this portal. Do not reuse an application that other systems depend on, and do not share its secret.
- Register the redirect URI `<AUTH_URL>/api/auth/callback/azure-ad` and no others. Use HTTPS in production.
- Grant only the delegated permissions for the features you will use. [API permissions and app registration](power-platform-api-permissions.md) lists the scope each feature needs. Leave out the rest; pages for a feature you did not consent to explain what is missing rather than failing silently.
- Delegated consent is granted by a tenant administrator, and a user can do only what both the consented scopes and their own roles allow. Review consent after any change to scopes.
- Prefer a certificate or a short-lived client secret stored in Key Vault, with an owner and an expiry reminder. Never commit the secret.
- Use [Privileged Identity Management](https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-configure) for the Power Platform, Dynamics 365, and Entra administrator roles that people hold, so those roles are eligible and time-bound rather than permanent. The portal acts with a signed-in person's access, so their standing privilege is the portal's privilege.
- Apply Conditional Access (multi-factor authentication, compliant device) to the app the way you would for any administrative tool.

## Single-tenant or multi-tenant

| Choice | How | What it means |
| --- | --- | --- |
| Single organization (recommended when the portal serves one tenant) | Register the app for your organization only, and set `AUTH_SIGNIN_TENANT_ID` to your tenant ID instead of `organizations` | Only accounts from your directory can start sign-in. This is the smallest exposure. |
| Multi-tenant | Register the app to support accounts in any organizational directory, and leave `AUTH_SIGNIN_TENANT_ID=organizations` | Users from other organizations can reach the sign-in screen. What they can then see depends on consent in their own tenant, on tenants being registered in the portal, and on portal roles. Choose this only when you intend to manage several tenants. |

A tenant-specific registration cannot be made multi-tenant by changing an
environment variable. For how portal roles bind to identities, and how
per-tenant roles work, follow [Portal roles and Entra app roles](rbac-entra-app-roles.md)
and do not rely on this page for authorization details.

## HTTPS, cookies, and the reverse proxy

- Set `AUTH_URL` to the canonical `https://` address. In production the portal requires it, and the session cookie is marked `Secure`.
- The portal sets HSTS in production. Terminate TLS at your proxy or platform with a current TLS version.
- The portal rebuilds forwarded host and protocol values from `AUTH_URL`. Even so, configure the proxy to **strip untrusted `X-Forwarded-*` headers from clients** and set its own.
- Rate limiting counts requests by client IP (taken from `X-Forwarded-For`) and, for signed-in users, by session. The IP part is only meaningful behind a proxy that appends the real client address and overwrites client-supplied values. Without that, the limit can be evaded or shared.
- Set `SERVER_ACTIONS_ALLOWED_ORIGINS` only for extra proxy hostnames; it does not exempt API requests from CSRF checks.
- Cookie names are namespaced with `AUTH_COOKIE_NAMESPACE`. Give each deployment a unique namespace and avoid sharing a parent domain with applications you do not control.

## Signing secret

`AUTH_SECRET` signs session cookies. Generate a new random value for every deployment:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Keep it only in your secret store. To rotate it, deploy the new value and restart. Every existing session becomes invalid and everyone signs in again, which is also the quickest way to end all sessions after a suspected exposure. Rotate on a schedule and whenever someone with access leaves. Do not reuse a development or test secret.

## Flags that must stay off in production

None of these should be set in a production environment. The portal refuses some of them there, but do not depend on that.

| Setting | What it does | Production |
| --- | --- | --- |
| `PORTAL360_ALLOW_SYNTHETIC_AUTH=1` | Test-only bypass that lets a holder of `AUTH_SECRET` mint a session without Entra sign-in. The portal refuses to start with it in production. | Never set |
| `AUTH_DISABLED=1` | Removes the Entra provider, so nobody can sign in. It is not a way to browse without signing in. | Never set |
| `AUTH_DEBUG=1` | Turns on verbose Auth.js debug logging, which can include sensitive request details. | Leave unset |
| `ENABLE_DEBUG_ENDPOINTS=1` | Lets `/api/auth/session-debug` and `/api/power-platform/copilot-studio/debug` answer (administrators only) in production. Without it they return 404. | Leave unset |
| `ENABLE_API_LOGGING=true` | Verbose request logging in several API routes. | Leave unset |
| `NEXT_PUBLIC_DEMO_MODE=true` | Shows a banner saying only sample data is in use. It changes no data access, so it would mislead users in a real deployment. | Leave unset |
| `PORTAL360_RESPONSE_CACHE=off`, `PORTAL360_DELEGATED_TOKEN_CACHE=off` | Diagnostic switches that bypass caches. | Leave unset except while diagnosing |
| `PORTAL360_DISABLE_TOKEN_AUDIT_LOG=1` | Stops the one-line token acquisition log. | Leave unset unless log volume is a problem |
| `RBAC_DEFAULT_ROLE` | The role a user gets with no other assignment. The default is `viewer`. | Keep `viewer`; see the roles guide before changing |

Also set `PORTAL360_REQUIRE_REDIS=1` and `PORTAL360_REQUIRE_COSMOS=1` so a
misconfigured deployment fails at startup instead of silently using memory.
These check configuration only, not connectivity; see
[STORAGE.md](STORAGE.md#fallbacks-and-logs).

## Secrets and identities

- Do not keep secrets in `.env.local` on a server. Use Azure Key Vault references or your platform's secret store, and a managed identity wherever the integration supports it (Redis and Cosmos DB both do, through Entra).
- `NEXT_PUBLIC_*` values are inlined into the browser bundle. Never put a secret in one. The tenant ID and the Application Insights connection string are public by design.
- Treat `PORTAL360_HITL_CONNECTOR_SECRET`, `PORTAL360_CRON_SECRET`, `PORTAL360_ALERT_WEBHOOK_URL`, and the Managed Apps worker secret as credentials: random, unique per deployment, and rotated if exposed.
- Give the runtime identity the least privilege it needs, for example the Cosmos DB built-in Data Contributor role on the one account, not subscription-wide rights.
- The application-identity features (app-only tenants, the scheduled guardrail sweep) act without a person. Enable them only if you need them, and review their audit records.

## Durable stores

- **Redis** holds sign-in tokens and rate-limit counters. Use a private Redis reachable only from the portal, with TLS, and a tier whose persistence matches how much a restart should cost you.
- **Cosmos DB** holds saved settings and the audit trail. Provision the database and containers first, then grant the runtime identity its data-plane role.
- **Files** (`App_Data`, the storage-history directory) are **single writer**. Run one portal process against them, on persistent private storage, even if Redis and Cosmos DB are configured.

[STORAGE.md](STORAGE.md) explains each store and has a restart verification procedure. [LIVE-ACCEPTANCE.md](LIVE-ACCEPTANCE.md) lists the operator steps that turn configured integrations into verified ones.

## Network exposure

- Put the portal behind a web application firewall or reverse proxy, and restrict inbound access to the people who need it (corporate network, VPN, or Conditional Access named locations) where you can.
- Keep Redis, Cosmos DB, and Key Vault off the public internet: private endpoints or service firewalls, reachable only from the portal.
- The Managed Apps worker listens on `127.0.0.1` only and needs a separate secret. Do not expose it. See [managed-apps-worker.md](managed-apps-worker.md).
- Allow outbound traffic only to what you use (see [what can leave your tenant boundary](SECURITY-AND-DATA.md#what-can-leave-your-tenant-boundary)). Set `AZURE_ENDPOINT` to your own endpoint if you use the assistant or analysis features, and leave the AI settings unset if you do not.

## Logging and audit

- Send server logs to a store you review. Look for repeated sign-in failures, rate-limit rejections, token acquisition errors, and storage fallback warnings.
- The audit trail records privileged actions. It lives in Cosmos DB; without it, privileged actions still run but leave no durable record. Keep the retention that your policies require.
- The Admin activity and Storage and durability pages show recent actions and whether each store is reachable.
- If you enable Application Insights, restrict who can read that resource: it contains request metadata.

## Backups

Back up what you keep: the Cosmos DB account (point-in-time restore), Redis only if its contents matter to you (sessions can be recreated by signing in), and the `App_Data` directory, which holds tenant registrations and role overrides. A damaged data file makes lookups fail with an error and is never overwritten, so restore it from backup. Test a restore.

## Dependency updates

- Dependabot opens weekly pull requests for npm packages and GitHub Actions. Review and merge them on a regular cadence, and prefer security updates promptly. See [Dependency updates and secret scanning](SUPPLY-CHAIN.md).
- Run `pnpm audit --prod` before each release, and rebuild after dependency or `NEXT_PUBLIC_*` changes.
- Watch this repository's security advisories, and [report vulnerabilities](../SECURITY.md) privately.

## Incident response basics

If you suspect misuse or a leaked secret:

1. **End sessions:** rotate `AUTH_SECRET` and restart. Flush the Redis session keys if you use Redis.
2. **Rotate credentials:** the app registration's client secret or certificate, `PORTAL360_*` secrets, any webhook URL, and Redis or Cosmos DB keys if you used them.
3. **Remove access:** in Entra, remove the user's role assignments, revoke their sessions, and, if the app itself may be compromised, remove its admin consent (Enterprise applications, Permissions) or disable the app registration.
4. **Review:** read the audit trail, Entra sign-in logs, and Power Platform admin activity for the period.
5. **Report:** tell the maintainer privately if the cause is in this project's code (see [SECURITY.md](../SECURITY.md)).
6. **Restore carefully:** re-consent only the scopes you need, and re-enable access once the cause is closed.
