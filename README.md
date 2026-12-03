# Power Platform & Copilot Studio Portal

> **Unofficial community project. Not an official Microsoft product.** It is not affiliated with, endorsed by, or supported by Microsoft. Microsoft, Azure, Power Platform, Copilot Studio, Dataverse, Power Automate, Entra, and related names are trademarks of their owners. Third-party logos and icons belong to their owners and are used only to identify the products the portal works with ([details](docs/ASSETS-AND-TRADEMARKS.md)).
>
> **Provided as is** under the [MIT License](LICENSE), with no warranty, no support commitment, and no service level agreement ([SUPPORT.md](SUPPORT.md)).

A task-first web portal for people who administer Power Platform and Copilot Studio. It brings environments, apps, flows, agents, data policies, costs, and an audit trail into one workspace. You sign in with your own Microsoft Entra account, and the portal acts with your delegated permissions.

**Status:** a community project, extracted from the maintainer's earlier private portal and maintained on a best-effort basis. There are no releases; `main` is the supported branch. Automated tests verify the code's contracts, not live tenant behavior, so confirm results in your own tenant before relying on them.

![Sample data: the Environments overview for a fictional organization, with environment types, capacity consumption, resource inventory, top storage consumers, and managed-environment coverage](docs/images/environments.png)

<table>
  <tr>
    <td width="50%"><img src="docs/images/home-posture.png" alt="Sample data: the admin home page with a Needs attention list, job cards, and an At a glance row of tenant figures"></td>
    <td width="50%"><img src="docs/images/home-access-states.png" alt="Sample data: the admin home page for a read-only user, where two checks that cannot run are explained with who can fix each one and what is needed"></td>
  </tr>
  <tr>
    <td><b>Start from the job.</b> Eight "What do you want to do?" cards and six task groups replace long menus, and the Needs attention strip shows what to look at first. A check that cannot run says so instead of showing zero.</td>
    <td><b>Missing access is explained.</b> When a check needs a portal role or a service is unavailable, the page says why, who can fix it, and what to ask for.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/agent-monitoring.png" alt="Sample data: the Copilot Studio dashboard with agent counts and charts for environments, publishing, generation, solutions, authentication, and connectors"></td>
    <td width="50%"><img src="docs/images/usage-trends.png" alt="Sample data: a Power Automate usage trend chart"></td>
  </tr>
  <tr>
    <td><b>Monitor every agent.</b> Counts, publishing status, classic versus modern, and solution management across all environments.</td>
    <td><b>Track adoption.</b> Power Apps, Power Automate, and Copilot Studio usage trends with CSV export.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/setup-verification.png" alt="Sample data: Setup verification results with passed checks and an admin-consent step explained"></td>
    <td width="50%"><img src="docs/images/connector-catalog.png" alt="Sample data: the connector catalog gallery with search and filters"></td>
  </tr>
  <tr>
    <td><b>Verify your setup.</b> A read-only page runs each configured integration and says what passed, what needs consent, and what to do next.</td>
    <td><b>Browse connectors.</b> Search the connector catalog by tier and publisher before writing a data policy.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/environments-dark.png" alt="Sample data: the Environments overview in the dark theme"></td>
    <td width="50%"><img src="docs/images/setup-verification-dark.png" alt="Sample data: Setup verification results in the dark theme"></td>
  </tr>
  <tr>
    <td colspan="2"><b>Light, dark, or system theme.</b> The whole portal follows your preference.</td>
  </tr>
</table>

<table>
  <tr>
    <td width="34%"><img src="docs/images/home-mobile.png" alt="Sample data: the admin home page in a 375 pixel wide window"></td>
    <td width="33%"><img src="docs/images/sign-in.png" alt="The signed-out page with a Sign In with Entra ID button"></td>
    <td width="33%"><img src="docs/images/setup-required.png" alt="The signed-out page of an unconfigured portal with a setup-required message"></td>
  </tr>
  <tr>
    <td><b>Works on a phone.</b> The home page reflows to one column.</td>
    <td><b>Sign in with Entra.</b> The real signed-out page.</td>
    <td><b>First-run guidance.</b> The real page of an unconfigured build.</td>
  </tr>
</table>

<sub>Screenshots show synthetic sample data for a fictional organization; no real tenant, user, or customer information appears in them. The two signed-out pages are real captures of an unconfigured build, and the other pages come from the portal's own components rendered with invented data. Real tenants will look different, and results depend on your permissions and consent.</sub>

**Highlights:** 80+ ready-made inventory reports, a Needs attention strip on the home page, data-policy impact analysis before you enforce, Copilot credit guardrails, an audit trail with change-freeze windows, and opt-in Teams or webhook alerts.

## What you can do

| Task | Highlights |
| --- | --- |
| **Agents** | Monitor all agents, step through a conversation in the debugger, review an agent against ten design anti-patterns, and create classic or modern agents. |
| **Environments & releases** | Manage environments and groups, request new ones, check solutions for deployment readiness, and plan for upcoming releases. |
| **Apps & flows** | Inventory of apps, cloud, desktop, and agent flows, and code apps; run logs and environment telemetry; and a managed app builder with a review-and-approve step. |
| **Dataverse & security** | Dataverse admin and analytics, security roles, user access, relationship diagrams, and service principal access. |
| **Governance & audit** | Data policies and impact analysis, connectors and human review, tenant settings and roles, an Audit & alerts workspace (admin activity, tenant drift, alerts), and a read-only view of Microsoft Purview (Data Map, lineage, Unified Catalog). |
| **Costs, capacity & usage** | Billing plans, pay-as-you-go guardrails, capacity and storage, adoption trends, recommendations, and known issues. |

## Quick start

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env.local   # then fill in your Entra app registration settings
pnpm dev                            # http://localhost:3100
```

You need Node 24 (see `.nvmrc`; `^22.22.3`, `^24.15.0`, and `>=26` are supported), pnpm 10, and a dedicated Entra web app registration. Installation needs no private package feed or credentials: the lockfile records package versions and integrity hashes, and pnpm downloads from the public npm registry (`https://registry.npmjs.org/`) unless your own npm configuration says otherwise. Full setup, permissions, and optional services (Redis, Cosmos DB, the assistant) are in the [reference](docs/REFERENCE.md#local-setup). Out of the box, sessions and saved data are **not durable**: the [storage guide](docs/STORAGE.md) says what survives a restart and how to confirm it from the portal.

## Security, privacy, and responsible use

- **Whose access:** the portal acts with the signed-in user's delegated permissions. A tenant administrator grants consent to your app registration, and the portal never grants access: you still need the Power Platform, Dataverse, and Copilot Studio roles for whatever you open. Optional application identities exist only if you configure them.
- **Responsible use:** run it only against tenants you administer or are authorized to use. Many pages change real settings.
- **Your data stays yours:** tokens stay on the server, and the stores are your own Redis, Cosmos DB, and local files. There is **no vendor telemetry**, and nothing is sent to the maintainer. The only optional outbound calls beyond the Microsoft APIs it manages (Application Insights, an AI endpoint, an alert webhook, and similar) happen if you configure them. See [what is stored and what can leave your tenant](docs/SECURITY-AND-DATA.md).
- **Deploying it:** follow the [hardened deployment guide](docs/HARDENED-DEPLOYMENT.md). Report a vulnerability privately through [SECURITY.md](SECURITY.md), never in a public issue, and never paste tenant data into an issue.
- **Recommended for any public or production deployment: single tenant.** Register the app as single-tenant and set `AUTH_SIGNIN_TENANT_ID` to your tenant GUID, so only your directory can sign in. Prefer `RBAC_ADMIN_OBJECT_IDS` (a verified tenant and object ID) over email lists for administrators, and make sure `HOME_TENANT_ID` is the tenant your administrators sign in from: the `RBAC_*` lists apply only to identities from that operator tenant, and roles are decided from the verified tenant and object ID, never from an email address alone. Use `organizations` only when you deliberately serve several organizations. Details are in [Portal RBAC](docs/rbac-entra-app-roles.md#identity-model).

### Upgrading an existing deployment (one time)

Authorization is now bound to the verified tenant and object ID. After you upgrade:

1. Set `HOME_TENANT_ID` to the tenant your administrators sign in from (or keep `AZURE_TENANT_ID` set to it), so your existing `RBAC_*` lists keep applying to you.
2. Everyone signs in once more. Sessions without a verified object ID are rejected.
3. List entries meant for people who sign in from a different tenant must be scoped as `<tenant-guid>:<value>`; unscoped entries apply only to the operator tenant.
4. Per-tenant role assignments that relied on a user from a third tenant must be granted again with `identityTenantId` and `objectId`. Other existing assignments keep working and bind to their user on first use.

The full migration notes are in [Portal RBAC](docs/rbac-entra-app-roles.md#migrating-from-earlier-versions).

## Learn more

- [Full reference](docs/REFERENCE.md): setup, prerequisites, reporting details, and validation status
- [Security model, data handling, and responsible use](docs/SECURITY-AND-DATA.md) and the [hardened deployment guide](docs/HARDENED-DEPLOYMENT.md)
- [Storage, durability and health](docs/STORAGE.md): what each store holds, Redis and Cosmos DB setup, the readiness check, and a restart verification procedure
- [Live acceptance checklist](docs/LIVE-ACCEPTANCE.md): the operator steps, and the read-only Setup verification page, that turn configured integrations into verified ones
- [Environment variables](docs/ENVIRONMENT-VARIABLES.md), [API permissions and app registration](docs/power-platform-api-permissions.md) (including [what to do when something is unavailable to you](docs/power-platform-api-permissions.md#when-something-is-unavailable-to-you)), and [portal roles and Entra app roles](docs/rbac-entra-app-roles.md)
- [Managed app builder](docs/managed-apps.md) and [its worker runbook](docs/managed-apps-worker.md)
- [Dependency updates and secret scanning](docs/SUPPLY-CHAIN.md) and [maintainer settings](docs/MAINTAINERS.md)
- [Assets and trademarks](docs/ASSETS-AND-TRADEMARKS.md) and [third-party notices](THIRD-PARTY-NOTICES.md)
- [Contributing](CONTRIBUTING.md), [support](SUPPORT.md), and the [code of conduct](CODE_OF_CONDUCT.md)

Licensed under the [MIT License](LICENSE).
