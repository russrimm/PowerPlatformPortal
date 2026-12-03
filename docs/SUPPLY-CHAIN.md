# Dependency updates and secret scanning

This page describes what the repository does automatically to keep dependencies
current and to catch committed credentials, what GitHub can and cannot do for
this particular repository, and the settings only the repository owner can turn
on. Nothing here changes repository settings by itself.

Availability below was checked with read-only GitHub API calls and the GitHub
documentation on 2026-12-02. Re-check it if the repository's owner, plan, or
visibility changes.

## What is in the repository

| Protection | Where | What it does |
| --- | --- | --- |
| Dependabot version updates | [`.github/dependabot.yml`](../.github/dependabot.yml) | Weekly pull requests for npm packages and for GitHub Actions. Minor and patch updates are grouped into one pull request per ecosystem, major updates arrive separately, at most five pull requests are open per ecosystem, and a cooldown holds back brand-new releases (7 days by default; 14 for npm majors, 3 for npm patches). |
| Pinned actions | [`.github/workflows/`](../.github/workflows) | Every third-party action is pinned to a full commit SHA with a trailing `# vX.Y.Z` comment, so a moved tag cannot change what runs. Dependabot updates the SHA and the comment together. |
| Secret scan | [`.github/workflows/secret-scan.yml`](../.github/workflows/secret-scan.yml), [`.gitleaks.toml`](../.gitleaks.toml) | On every pull request and push to `main`, scans the full git history with [gitleaks](https://github.com/gitleaks/gitleaks) and fails the check on a finding. Output is redacted. |
| Ignore rules | [`.gitignore`](../.gitignore) | Keeps `.env*` (except `.env.example`), `.next*` build output, `.next-production-check`, `*.log`, key and certificate files, and runtime stores out of git. |
| Guard tests | `tests/unit/ci-workflow.test.ts`, `tests/unit/supply-chain.test.ts`, `tests/unit/repository-references.test.ts` | Fail if an action is unpinned, a workflow gains write permissions, secrets, or `pull_request_target`, `dependabot.yml` lists an ecosystem the repository has no manifest for, or `.env*` stops being ignored. |

### Dependabot and pnpm

This is a pnpm project. Dependabot has no `pnpm` ecosystem value: it reads
`pnpm-lock.yaml` (pnpm 7 through 12) through the **`npm`** ecosystem, which is
what `dependabot.yml` uses. GitHub's ecosystem reference notes one caveat: when
pnpm writes `pnpm-lock.yaml` as two YAML documents (the default for pnpm 12
projects that pin a pnpm version), the dependency graph cannot read it, so
Dependabot alerts and security updates stop working for it, although version
updates still do. This repository pins pnpm 10 and its lockfile has a single
document, so it is not affected today. Re-check this before moving to pnpm 12.

Only `npm` and `github-actions` are enabled because those are the only manifests
that exist. Do not add other ecosystems until there is something for them to update.

### What Dependabot does not cover

The Redis image in `.github/workflows/redis-integration.yml` is **not** updated
by Dependabot. Its `docker` ecosystem reads Dockerfiles, Docker Compose files,
and Kubernetes or Helm manifests; GitHub's documentation does not list service
containers named inside a workflow file. The image is pinned to the Redis 7 line
by tag (`redis:7-alpine`) so patch and security releases still arrive, and the
workflow carries a note to review the tag by hand when moving to a newer Redis.
A digest pin was not used because nothing would keep it current.

### Updating a pinned action by hand

Dependabot normally does this. To do it manually, resolve the real tag, peeling
an annotated tag to its commit, and confirm the commit exists in that repository:

```powershell
gh api repos/actions/checkout/git/ref/tags/v7          # object.type is "commit" or "tag"
gh api repos/actions/checkout/git/tags/<sha>           # only when object.type is "tag"; use object.sha
gh api repos/actions/checkout/commits/<commit-sha> --jq .sha
```

Then write `uses: owner/repo@<40-character sha> # vX.Y.Z` with the exact release
tag that points at that commit.

## Secret scanning

### GitHub-native secret scanning depends on visibility

GitHub documents secret scanning as available for public repositories (free),
for organization-owned private and internal repositories with GitHub Secret
Protection on GitHub Team or GitHub Enterprise Cloud, and for user-owned
repositories only on GitHub Enterprise Cloud with Enterprise Managed Users
([About secret scanning](https://docs.github.com/en/code-security/concepts/secret-security/about-secret-scanning)).
Push protection is part of the same feature. While this repository was private
and owned by a personal account, neither was available: `security_and_analysis`
was empty and `secret-scanning/alerts` answered "Secret scanning is disabled on
this repository".

In a public repository, turn on secret scanning and push protection (see
[MAINTAINERS.md](MAINTAINERS.md)). The gitleaks workflow stays in place as
defense in depth, and it is the only protection when the repository is private
and owned by a personal account.

### The in-repository scan

`secret-scan.yml` downloads a pinned gitleaks release (8.30.1), verifies its
SHA-256 against the value recorded in the workflow before extracting it, and runs
`gitleaks git` over the full history with `.gitleaks.toml`. gitleaks is MIT
licensed and the command-line binary needs no license key. The workflow does
not use the separate gitleaks GitHub Action, which asks organization accounts
for a key. The job has `contents: read` only, uses no secrets, and does not run
on `pull_request_target`.

`.gitleaks.toml` keeps the default rules and adds only two exemptions, each tied
to one file and to the exact line shape that triggers it, so a real secret added
to the same file is still reported:

- `extraction-manifest.json`: lines that are a source path mapped to a SHA-256 file hash.
- `src/lib/ppToken.ts`: the two lines that hold Microsoft's public Power Platform and Power Apps first-party application ID GUIDs.

The current history and working tree pass. As a control, a synthetic token and a
non-GUID value on the exempted `ppToken.ts` line shape were both still reported
in a throwaway repository outside this project.

### Running it locally

Install gitleaks 8.30.1 or later, then run from the repository root (the
exemptions use repository-relative paths, so a scan started elsewhere reports the
false positives again):

```powershell
gitleaks dir --config .gitleaks.toml --redact --no-banner .   # working tree, including uncommitted files
gitleaks git --config .gitleaks.toml --redact --no-banner .   # committed history, as CI does
```

### If the scan fails

1. Treat the value as exposed. Revoke or rotate it at its source first; deleting it from git does not make it safe, because the old commits stay readable.
2. Do not paste the value into an issue, pull request, or chat. The log is redacted; report the file and rule only.
3. Remove it from the code and load it from an environment value instead.
4. Add an exemption to `.gitleaks.toml` only for a demonstrable false positive, scoped to one file and one line shape, with a description that says why it is not a credential.

To move to a newer gitleaks, change `GITLEAKS_VERSION` and `GITLEAKS_SHA256`
together in `secret-scan.yml`, copying the checksum for `gitleaks_<version>_linux_x64.tar.gz`
from `gitleaks_<version>_checksums.txt` in the release assets.

## Settings only the repository owner can change

These were all read from the GitHub API on 2026-12-02 and are **not** changed by
this repository's code. None of them can be turned on from a pull request.

| Setting | Current state | What to do |
| --- | --- | --- |
| Dependabot alerts | Off (the vulnerability-alerts endpoint answers 404) | Turn on under repository Settings, Security, Advanced Security. Free for public and private repositories. This also enables the dependency graph the alerts need. |
| Dependabot security updates | Off (`enabled: false`) | Turn on in the same place, after alerts. Security updates are not delayed by the cooldown. |
| Dependabot version updates | Starts once `.github/dependabot.yml` is on `main` | Nothing to enable. Check the Dependabot page under Insights, Dependency graph after the first Monday. |
| Secret scanning and push protection | Not available while the repository is private and personally owned (see above) | Free for public repositories: turn both on under Settings, Advanced Security once the repository is public. |
| Private vulnerability reporting | Not enabled (the API answers 404) | Recommended for a public repository. [SECURITY.md](../SECURITY.md) points reporters at it, and falls back to contacting the maintainer when it is off. |
| Require actions pinned to a full commit SHA | Off (`sha_pinning_required: false`) | Turn on under Settings, Actions, General **after** this change is merged to `main`. Turning it on first would fail the workflows on `main` that still use tags. |
| Branch protection or ruleset on `main` | None (`protected: false`, no rulesets) | Require a pull request and these status checks, using the exact check names: `Install, typecheck, lint, test, build`, `Redis integration test`, and `Scan history for secrets`. Do not require the Pages workflow. A check can only be required after it has run once. |

Everything else in this table needs a person with admin rights on the
repository; the portal and its pipelines never change these themselves.
