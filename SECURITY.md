# Security policy

## Supported versions

This repository has no releases or version tags. Only the `main` branch is
supported: fixes land there, and nothing older receives security updates. This
is a community project provided as is, with no service level agreement.

## Reporting a vulnerability

**Please do not describe a vulnerability in a public issue, pull request, or
discussion.** Never include real tokens, client secrets, tenant data, or user
data in a report.

Report it privately through GitHub:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability** (GitHub private vulnerability reporting).

If that option is not available, contact the maintainer, [@russrimm](https://github.com/russrimm),
through the contact options on their GitHub profile and ask for a private
channel. Do not put exploit details in a public message while asking.

A useful report says:

- what is affected (a page, an API route under `src/app/api`, or a workflow) and the commit you looked at,
- the steps to reproduce it and what you expected instead,
- the impact you believe it has, including whether it needs a signed-in user or a particular Power Platform or portal role.

This is a volunteer project. Reports are handled on a best-effort basis, with no
guaranteed response or fix time. Coordinated disclosure is appreciated: please
give the maintainer a reasonable chance to fix an issue before you publish it.

## Scope

In scope: this repository's code, workflows, and documentation, for example
authentication, authorization, session handling, request forgery, injection,
server-side request forgery, token or secret exposure, and unsafe defaults.

Out of scope:

- Vulnerabilities in Microsoft services, Next.js, or other third-party software themselves. Report those to their owners. A dependency advisory that affects how this portal uses a package is in scope.
- Findings that need an attacker to already hold the victim's credentials or tenant administrator rights, unless they cross a boundary the portal promises to enforce.
- Misconfiguration of your own deployment, such as running with the flags listed in [Flags that must stay off in production](docs/HARDENED-DEPLOYMENT.md#flags-that-must-stay-off-in-production).
- Denial of service through volume, social engineering, and physical attacks.
- Automated scanner output with no demonstrated impact.

Please test only against environments you own or are authorized to test. This
policy does not grant permission to access anyone else's tenant or data, and it
makes no legal promise about how reports or testing will be treated.

## If you find a committed secret

Revoke or rotate it at its source first. Removing it from git does not make it
safe, because earlier commits stay readable. Then tell the maintainer which file
and which kind of credential it is, through the private channel above, without
pasting the value.

## Hardening and supply chain

How to run the portal safely is in [docs/HARDENED-DEPLOYMENT.md](docs/HARDENED-DEPLOYMENT.md),
and what it stores and sends is in [docs/SECURITY-AND-DATA.md](docs/SECURITY-AND-DATA.md).
How dependencies are kept current, how the repository is scanned for committed
credentials, and the recommended repository settings are described in
[docs/SUPPLY-CHAIN.md](docs/SUPPLY-CHAIN.md) and [docs/MAINTAINERS.md](docs/MAINTAINERS.md).
