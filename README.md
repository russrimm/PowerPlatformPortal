# Power Platform & Copilot Studio Portal

> **Unofficial community project. Not an official Microsoft product.** It is not affiliated with, endorsed by, or supported by Microsoft. Microsoft, Azure, Power Platform, Copilot Studio, Dataverse, Power Automate, Entra, and related names are trademarks of their owners. Third-party logos and icons belong to their owners and are used only to identify the products the portal works with ([details](docs/ASSETS-AND-TRADEMARKS.md)).
>
> **Provided as is** under the [MIT License](LICENSE), with no warranty, no support commitment, and no service level agreement ([SUPPORT.md](SUPPORT.md)).

A task-first web portal for people who administer Power Platform and Copilot Studio. It brings environments, apps, flows, agents, data policies, costs, and an audit trail into one workspace. You sign in with your own Microsoft Entra account, and the portal acts with your delegated permissions.

**Status:** a community project, extracted from the maintainer's earlier private portal and maintained on a best-effort basis. There are no releases; `main` is the supported branch. Automated tests verify the code's contracts, not live tenant behavior, so confirm results in your own tenant before relying on them.

<!-- SCREENSHOTS (placeholder): these are the current images. The screenshots work replaces them with sample-data images and wires in the final set. -->
![Environments overview: capacity, resources, storage, and managed-environment coverage at a glance](docs/images/environments.png)
<table>
  <tr>
    <td width="50%"><img src="docs/images/home-posture.png" alt="Home page with a task-first menu and the tenant posture panel"></td>
    <td width="50%"><img src="docs/images/agent-monitoring.png" alt="Copilot Studio monitoring dashboard with agent distribution charts"></td>
  </tr>
  <tr>
    <td><b>Start from the job.</b> Eight "What do you want to do?" cards and six task groups replace long menus, and the Needs attention strip shows what to look at first. A check that cannot run says so instead of showing zero.</td>
    <td><b>Monitor every agent.</b> Counts, publishing status, classic versus modern, and solution management across all environments.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/usage-trends.png" alt="Power Automate usage trend chart"></td>
    <td width="50%"><img src="docs/images/environments-dark.png" alt="Environments overview in the dark theme"></td>
  </tr>
  <tr>
    <td><b>Track adoption.</b> Power Apps, Power Automate, and Copilot Studio usage trends with CSV export.</td>
    <td><b>Light, dark, or system theme.</b> The whole portal follows your preference.</td>
  </tr>
</table>
<!-- END SCREENSHOTS (placeholder) -->

<sub>Screenshots come from a development tenant with sample and lab data, and the signed-in user's name and tenant ID are blurred. They illustrate the interface and are not real customer data. Tiles and banners that read "Unavailable" or ask you to sign in again are real states, shown as they appear when a source cannot be read.</sub>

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

Licensed under the terms in [LICENSE](LICENSE).
