# Contributing

Thank you for helping. This is a community project, and contributions of every
size are welcome: bug reports, documentation fixes, tests, and code.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
To report a security problem, do **not** open an issue; follow
[SECURITY.md](SECURITY.md).

## License of contributions

This project is licensed under the [MIT License](LICENSE). By submitting a
contribution you agree that it is provided under that license. There is
currently no separate contributor license agreement (CLA) or Developer
Certificate of Origin (DCO) sign-off to complete. Only contribute work you
have the right to share under the MIT license, and do not include code or
assets copied from sources whose terms do not allow it (see
[Assets and trademarks](docs/ASSETS-AND-TRADEMARKS.md)).

## Before you start

- Look for an existing issue. For anything larger than a small fix, open an issue first so the approach can be agreed before you invest time.
- **Never include real tenant data** in an issue, pull request, test, or screenshot: no tenant IDs, user names or email addresses, tokens, secrets, or customer data. Use `contoso`, `example.test`, and all-zero GUIDs (`00000000-0000-0000-0000-000000000000`) in examples and tests.
- Use US English in code comments, documentation, and interface text.

## Set up

You need Node.js (the version in [`.nvmrc`](.nvmrc), 24 at the time of writing) and pnpm 10 (the version in `package.json`, for example through Corepack: `corepack enable`).

```powershell
pnpm install --frozen-lockfile      # public npm registry; no private feed or credentials
Copy-Item .env.example .env.local   # then fill in your own Entra app registration settings
pnpm dev                            # http://localhost:3100
```

Never commit `.env.local` or any other environment file; they are ignored by git. The [reference](docs/REFERENCE.md#local-setup) covers prerequisites, and [ENVIRONMENT-VARIABLES.md](docs/ENVIRONMENT-VARIABLES.md) covers every setting. Running the unit tests needs no environment values and no tenant.

## Check your change

Run these before opening a pull request. They are the same commands the CI workflow runs, in the same order:

```powershell
pnpm typecheck
pnpm lint        # must report 0 errors, and your change must not add new warnings
pnpm test
pnpm build
```

- Add or update tests for behavior you change or fix. Tests live in `tests/unit` and run with Vitest. Prefer a few focused cases that would fail without your change.
- If you change a file listed in `extraction-manifest.json`, the standalone-scope test fails until its hash is recorded under `standaloneHashes`. The hashes are of the CRLF form of each text file, so they verify on Windows and Linux alike; the `fileHash` helper in `tests/unit/standalone-scope.test.ts` shows how one is computed.
- Keep documentation in step with the code. Links between documents are checked by a test.
- User-visible text must say what is happening and what to do next. Do not show a blank or zero for something that could not be read; the access-state components exist for that.

## Pull requests

- Keep each pull request focused on one change, and describe what changed, why, and how you verified it. The pull request template asks for this.
- Write commit messages in the imperative mood with a short summary line (for example, "Refuse role changes that cannot be audited"), and explain the reason in the body when it is not obvious.
- Do not mix formatting-only changes with functional ones.
- Do not edit generated or vendored files by hand.
- A maintainer reviews every pull request. CI must pass: type check, lint, tests, build, the Redis integration test, and the secret scan. Workflows from first-time contributors wait for a maintainer to approve them.
- Be patient: this is maintained on a best-effort basis (see [SUPPORT.md](SUPPORT.md)).

## Dependencies and workflows

- Dependabot proposes npm and GitHub Actions updates weekly. See [Dependency updates and secret scanning](docs/SUPPLY-CHAIN.md).
- Third-party actions in `.github/workflows` must be pinned to a full commit SHA with a trailing `# vX.Y.Z` comment. Workflows must not use secrets, write permissions, or `pull_request_target`; tests enforce this.
- Adding a dependency needs a reason in the pull request, and its license must be compatible with the MIT license. Regenerate [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) with the command in that file.

## Continuous integration

CI runs on every pull request and every push to `main`, on a clean runner, with no secrets. What it runs, in what order, and why the build needs no environment values are described in the [reference](docs/REFERENCE.md#continuous-integration). Beyond the commands above it also runs a [Redis integration workflow](.github/workflows/redis-integration.yml) and a [secret scan](.github/workflows/secret-scan.yml).

## Maintainers

Recommended repository settings for maintainers are in [docs/MAINTAINERS.md](docs/MAINTAINERS.md).
