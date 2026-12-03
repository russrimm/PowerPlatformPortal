# Support

This is a community project, provided **as is** under the [MIT License](LICENSE).
It is not an official Microsoft product, and Microsoft does not support it.

## What to expect

- Support is **best effort**, by volunteers, with **no service level agreement** and no guaranteed response time.
- There is no private support channel and no paid support.
- Fixes land on the `main` branch. There are no releases or long-term supported versions.

## Where to ask

| You want to | Do this |
| --- | --- |
| Report a bug or ask for a feature | [Open an issue](https://github.com/russrimm/PowerPlatformPortal/issues/new/choose) and fill in the form. |
| Ask how to set something up | Read the [reference](docs/REFERENCE.md), the [environment variables](docs/ENVIRONMENT-VARIABLES.md), the [API permissions guide](docs/power-platform-api-permissions.md), and the [hardened deployment guide](docs/HARDENED-DEPLOYMENT.md) first. If they do not answer it, open an issue. |
| Report a security vulnerability | **Do not open an issue.** Follow [SECURITY.md](SECURITY.md). |
| Report abusive behavior | Follow the [Code of Conduct](CODE_OF_CONDUCT.md). |
| Contribute a fix | Read [CONTRIBUTING.md](CONTRIBUTING.md). |

## Before you open an issue

- **Never paste tenant data into an issue.** No tokens, client secrets, cookies, tenant IDs, environment IDs, user names or email addresses, customer data, or screenshots that show them. Issues on a public repository are visible to everyone and are indexed by search engines. Replace identifiers with placeholders such as `00000000-0000-0000-0000-000000000000` and names with `contoso`.
- Say what you expected, what happened, the steps to reproduce it, and the commit you are running.
- Many "unavailable" or "needs permission" messages are the portal reporting a real Microsoft consent or role gap rather than a bug. [When something is unavailable to you](docs/power-platform-api-permissions.md#when-something-is-unavailable-to-you) explains how to tell.
- Problems with Power Platform, Copilot Studio, Dataverse, Entra, or Azure themselves belong with Microsoft support, not here.
