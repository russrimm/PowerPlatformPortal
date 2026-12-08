# Power Platform & Copilot Studio Portal

**One portal to see, govern, and control your Power Platform environments and Copilot Studio agents.**

![Environments overview: capacity, resources, storage, and managed-environment coverage at a glance](docs/images/environments.png)

Power Platform administration is spread across the admin center, Power Apps, Power Automate, Copilot Studio, Dataverse, and Azure. This portal brings it into one task-first workspace. It signs in with your own Microsoft Entra account and acts with your own permissions, so it never sees more than you are allowed to see.

## Why teams use it

| | |
| --- | --- |
| **See everything** | Environments, apps, flows, and agents across your tenants in one place, with 80+ ready-made inventory reports you can search and export. |
| **Know what needs attention** | A Needs attention strip at the top of the home page flags drift, capacity pressure, pending reviews, and failed admin actions, and says so when a check could not run. Each check loads on its own, so figures appear as they arrive and one unavailable source never hides the rest. |
| **Govern before you enforce** | See which apps and flows a data policy would break before you turn it on. Risky Copilot Studio connector requests wait for a human decision. |
| **Keep AI spend in check** | Set Copilot credit allocations and overage controls, and cap pay-as-you-go spend with automatic guardrails. |
| **Prove who changed what** | A searchable audit trail of every sensitive action, plus change freeze windows that flag changes made while a freeze is active. |
| **Hear about it first** | Opt-in Teams or webhook alerts for drift, failed admin actions, and pending reviews, so nobody has to keep the portal open. |
| **Safe by design** | Entra sign-in, role-based access, CSRF protection, tenant scoping, audited writes, and approval before sensitive changes. Missing consent or access is shown, never hidden. |

## A look inside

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

<sub>Screenshots come from a development tenant, with the signed-in user's name and tenant ID blurred. Tiles and banners that read "Unavailable" or ask you to sign in again are real states, shown as they appear when a source cannot be read.</sub>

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

You need Node 24 (see `.nvmrc`), pnpm 10, and a dedicated Entra web app registration. Installation needs no private package feed or credentials: the lockfile records package versions and integrity hashes, and pnpm downloads from the public npm registry (`https://registry.npmjs.org/`) unless your own npm configuration says otherwise. Full setup, permissions, and optional services (Redis, Cosmos DB, the assistant) are in the [reference](docs/REFERENCE.md#local-setup). Out of the box, sessions and saved data are **not durable**: the [storage guide](docs/STORAGE.md) says what survives a restart and how to confirm it from the portal.

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` on every pull request and every push to `main`. The production build runs daily at 06:43 UTC or through **Run workflow**, after the same checks. On a clean Ubuntu runner it uses Node from `.nvmrc`, pnpm from `package.json`, and no secrets or environment values. Lint fails on errors only, not on existing warnings. Run all checks and `pnpm build` locally before opening a pull request. A separate [Redis integration workflow](.github/workflows/redis-integration.yml) runs the session-store and health-check tests against a throwaway Redis container daily at 06:53 UTC or manually, rather than reinstalling dependencies on every PR update. The [secret scan](.github/workflows/secret-scan.yml) still checks every PR and main push for committed credentials. Third-party actions are pinned to commit SHAs, and Dependabot proposes npm and Actions updates weekly. Read [SECURITY.md](SECURITY.md) to report a vulnerability, and [dependency updates and secret scanning](docs/SUPPLY-CHAIN.md) for what is automated and the GitHub settings only the repository owner can turn on.

## Learn more

- [Full reference](docs/REFERENCE.md): setup, prerequisites, reporting details, and validation status
- [Storage, durability and health](docs/STORAGE.md): what each store holds, Redis and Cosmos DB setup, the readiness check, and a restart verification procedure
- [Live acceptance checklist](docs/LIVE-ACCEPTANCE.md): the operator steps, and the read-only Setup verification page, that turn configured integrations into verified ones
- [Dependency updates and secret scanning](docs/SUPPLY-CHAIN.md): Dependabot, pinned actions, the secret scan, and the settings the owner must enable
- [Environment variables](docs/ENVIRONMENT-VARIABLES.md)
- [API permissions and app registration](docs/power-platform-api-permissions.md), including [what to do when something is unavailable to you](docs/power-platform-api-permissions.md#when-something-is-unavailable-to-you)
- [Portal roles and Entra app roles](docs/rbac-entra-app-roles.md)
- [Managed app builder](docs/managed-apps.md)

The portal never grants access: you still need the Power Platform, Dataverse, and Copilot Studio roles for whatever you open. Local checks verify the code's contracts, not live tenant data, so confirm results against your own tenant before relying on them.

Licensed under the terms in [LICENSE](LICENSE).
