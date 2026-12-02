# Security policy

## Supported versions

This repository has no releases or version tags. Only the `main` branch is
supported: fixes land there, and nothing older receives security updates.

## Reporting a vulnerability

Please do not describe a vulnerability in a public place, and never include real
tokens, client secrets, tenant data, or user data in a report.

GitHub private vulnerability reporting is **not enabled** for this repository,
so report a vulnerability by contacting the owner, [@russrimm](https://github.com/russrimm),
on GitHub. Because the repository is private, an issue is visible only to people
who have access to it: use one only to ask for a private channel, and keep
exploit details out of it until you have one.

A useful report says:

- what is affected (a page, an API route under `src/app/api`, or a workflow) and the commit you looked at,
- the steps to reproduce it and what you expected instead,
- the impact you believe it has, including whether it needs a signed-in user or a particular Power Platform or portal role.

If the repository later enables private vulnerability reporting, use the
**Report a vulnerability** button on its Security tab instead.

## If you find a committed secret

Revoke or rotate it at its source first. Removing it from git does not make it
safe, because earlier commits stay readable. Then tell the owner which file and
which kind of credential it is, without pasting the value.

## Dependency and secret-scanning setup

How dependencies are kept current, how the repository is scanned for committed
credentials, and the GitHub settings only the owner can turn on are described in
[docs/SUPPLY-CHAIN.md](docs/SUPPLY-CHAIN.md).
