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
| Dependency audit | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), step "Audit production dependencies" | After the install, runs `pnpm audit --prod --audit-level=high` and fails the job on a high or critical advisory in a production dependency. See [Known vulnerabilities in dependencies](#known-vulnerabilities-in-dependencies). |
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

## Known vulnerabilities in dependencies

Checked on 2026-12-03 with pnpm 10.34.5 against the npm audit service
(`pnpm audit --prod` for production dependencies, `pnpm audit` for everything).
The numbers move whenever a new advisory is published, so re-run the commands
rather than trusting this page.

### What CI enforces, and why only that

CI runs `pnpm audit --prod --audit-level=high` and fails on a **high or critical
advisory in a production dependency**. It passes today (0 high, 0 critical).
Three choices keep it from producing noise:

- **Production only.** Dev-only tooling (ESLint, Vitest) never ships, and its advisories would fail unrelated pull requests the day they are published.
- **High and above.** Moderate and low advisories are tracked in this page instead, because many have no patched release inside the range a parent package allows.
- **Blocking, not advisory.** A known high-severity production advisory is exactly what should not reach `main`, and the audit needs no secrets or extra tooling.

The step reads the live advisory database, so it can start failing with no code
change when a new advisory appears, and it can fail on a registry outage (re-run
the job). When it fails: upgrade the parent package that pulls the dependency; if
no patched release exists and the code path is not reachable, add the advisory
to pnpm's audit ignore list (`pnpm.auditConfig.ignoreGhsas` in `package.json`)
and record the reasoning in the table below in the same pull request.

### Counts before and after

| Scope | Before (2026-12-03, `main` lockfile) | After |
| --- | --- | --- |
| Production (`pnpm audit --prod`) | 20: 0 critical, 4 high, 14 moderate, 2 low | 3: 0 critical, 0 high, 2 moderate, 1 low |
| Everything (`pnpm audit`) | 35: 1 critical, 8 high, 23 moderate, 3 low | 12: 1 critical, 1 high, 8 moderate, 2 low |
| Dev-only (everything minus production) | 15: 1 critical, 4 high, 9 moderate, 1 low | 9: 1 critical, 1 high, 6 moderate, 1 low |

### What changed

| Package | Change | Resolves |
| --- | --- | --- |
| `next` | 16.4.1 to 16.4.6 (exact pin, newest 16.4.x patch release on the registry) | Seven advisories fixed in 16.4.5; see the next section |
| `@azure/identity` | 4.13.1 to 4.14.1 (exact pin) | GHSA-xcx6-jx8p-x3h5 (high, `@azure/msal-node` below 7.1.0): 4.14.1 depends on `@azure/msal-node` `^7.1.0` |
| `@redis/client`, `@redis/entraid` | `^6.0.1` to `^6.4.0` (resolves 6.0.1 to 6.4.0) | The same advisory: `@redis/entraid` 6.0.1 pinned `@azure/msal-node` 5.6.0, 6.4.0 requires `^7.1.0` |
| `@azure/monitor-opentelemetry` | `^1.18.2` to `^1.21.0` (resolves 1.18.2 to 1.21.0) | GHSA-45rx-2jwx-cxfr (high, `@opentelemetry/propagator-jaeger` 2.8.0 to 2.10.0), GHSA-qqmp-wf37-98f9 (`instrumentation-mysql` and `-pg` publish the database user name) |
| `@opentelemetry/api` | `^1.9.0` to `1.9.1` (exact pin) | Keeps one copy of the API. `@azure/monitor-opentelemetry` asks for `^1.9.1`, which would otherwise resolve to 1.10.0 next to 1.9.0, and the OpenTelemetry SDK packages declare a peer range that stops below 1.10.0 |
| `fast-xml-parser` | `^5.5.7` to `^5.12.1` (resolves 5.7.1 to 5.12.1) | GHSA-474x-hrwr-fgx4 and GHSA-7cfw-w2rf-f3jc (quadratic-time parsing) |
| `isomorphic-dompurify` | `^3.10.0` to `^4.9.0` (resolves 3.10.0 to 4.9.0; added 2026-12-04) | GHSA-hrxw-jjj6-2g2j (high, DOMPurify `SAFE_FOR_TEMPLATES` bypass, `dompurify` below 3.5.0): 4.9.0 depends on `dompurify` `^3.5.0`. The sanitizer tests in `tests/unit/sanitize-behavior.test.ts` pass unchanged |
| `dompurify` (through `jspdf`) | Lockfile only: 3.4.17 to 3.5.0, inside the `^3.3.1` range `jspdf` 4.2.1 allows (added 2026-12-04) | The same advisory by the other path, so `pnpm audit --prod --audit-level=high` is green again |
| `vitest` | 4.1.11 to 4.1.12 (exact pin) | The two `@vitest/mocker` advisories (dev only) |
| `brace-expansion`, `js-yaml` | Lockfile only, inside the ranges their parents already allow | GHSA-q2hr-2g5m-vwhr (all three lines), GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p, GHSA-2883-xcg3-v3hh |
| Removed (no code referenced them) | `gsap`, `pptxgenjs`, `mssql`, `@types/mssql`, `mammoth`, `swiper`, `@radix-ui/react-progress` | `gsap` also carried the non-OSI "no charge" license; removing `pptxgenjs` removes `image-size` (two high advisories, fixed only in a major release that `pptxgenjs` 4.0.1, the latest, does not allow) |

There are no `pnpm.overrides`. Each fix came from a direct upgrade, from a
parent package, or from refreshing a lockfile entry inside the range its parent
already allows. `eslint-config-next` stays at `^16.0.10` (resolves 16.1.4): the
16.4.x line pulls `eslint-plugin-react-hooks` 7.1.x, whose new React Compiler
rules turn the lint run into 3 errors and about 100 more warnings in existing
code. That needs its own clean-up. No advisory affects `eslint-config-next`.

A package was removed only when no tracked file, including docs, tests, scripts
and the `tools` folder, mentions it. They all arrived in the first commit with the
original application and were never imported here.

### Next.js 16.4.6 and this application

All seven Next.js advisories fixed in 16.4.5 are patched by the upgrade. Most do
not apply to this configuration, which was checked in the code and in the
installed documentation, not assumed:

| Advisory | Applies here? |
| --- | --- |
| GHSA-rhh4-g77r-r9qj, GHSA-vc7v-qv4w-wrv8, GHSA-mfr8-8qww-v76h (cross-user cache disclosure with `use cache`) | No. The source has no `use cache` directive and does not enable `cacheComponents`. `unstable_cache` is used by one route (`role-definitions`) and is not affected on its own. |
| GHSA-vvgp-ww4w-46vf (shared fallback shell poisoning) | No. It needs `cacheComponents: true`. |
| GHSA-f3mh-rxg3-f5g2 (HttpOnly cookie in `x-middleware-set-cookie` on Edge routes) | No. No route sets `runtime = 'edge'`; the proxy runs on the Node.js runtime. |
| GHSA-pc58-hwjq-p385 (response desynchronization behind a pipelining HTTP/1.1 proxy) | Possibly. `api/power-platform/copilot-studio/licensing-reports` returns an upstream response body through `NextResponse`. Patched. |
| GHSA-7qx7-33qx-rqx2 (SVG check bypass in `/_next/image`) | Low. `images.dangerouslyAllowSVG` is already `true` and no `remotePatterns` are configured, so the optimizer only serves local files. Patched. |

Checked against a production build of this branch with no cookies and placeholder
settings (no real tenant was contacted; external requests were blocked in the
browser):

- 17 sampled API routes answer 401 signed out; no route answered 500.
- Pages render the sign-in screen and the client sends signed-out visitors there; Edge (headless) shows no console errors, including CSP violations.
- Security headers are intact on pages and on API errors: the CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, and HSTS; `X-Powered-By` is absent.
- The CSP nonce differs on every request and every inline script on the sign-in page carries the current nonce.
- `/_next/image` rejects an external URL (400) and an unknown local path (404), and the server answers a forged session cookie on a mutating call with the CSRF refusal (403).
- Pages and unknown routes carry `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`.

Cache headers on API responses were also reviewed, because several of these
advisories are about one user's response reaching another. API route handlers
send no `Cache-Control` unless the route sets one (Next.js adds none), and
three authenticated routes set `public`, which lets a CDN or reverse proxy store
one user's data and replay it to the next: `environments`, `apps`, and
`graph/me/photo`. They now send `private, max-age=...`, and
`tests/unit/api-cache-headers.test.ts` fails if any API route sets `public` or
`s-maxage`. A blanket `private, no-store` default through `next.config.ts` was
tried and rejected: Next.js applies it over a route's own header, which would
remove the intentional `private, max-age` caching on several routes. Routes that
send no header at all are unchanged.

### Advisories left open on purpose

Production:

| Advisory | Why it is still open | Exposure here | Remove when |
| --- | --- | --- | --- |
| GHSA-3v2p-hm54-8qcq, `@opentelemetry/instrumentation-http` 0.221.0 (moderate; inbound URL query strings are written to server spans unredacted) | The fix is 0.222.0. The newest `@azure/monitor-opentelemetry` (1.21.0) depends on `^0.221.0`, and a `0.x` caret range does not admit 0.222. An override would put an untested minor of a pre-1.0 package under Microsoft's exporter, and telemetry cannot be verified without a live Application Insights resource. | Telemetry is off unless `APPLICATIONINSIGHTS_CONNECTION_STRING` is set. When on, query strings (for example the sign-in callback's single-use authorization code) are readable by whoever can read that Application Insights resource, which the operator owns. | A `@azure/monitor-opentelemetry` release that depends on `instrumentation-http` 0.222 or later |
| GHSA-w5hq-g745-h8pq, `uuid` 8.3.2 through `exceljs` (moderate; `v3`, `v5`, `v6` skip a bounds check on a caller-supplied buffer) | The fix is `uuid` 11.1.1 or later, a major release; `exceljs` 4.4.0, the latest, pins `^8.3.0`. | Not reachable. `exceljs` calls only `v4()` with no buffer (`cf-rule-ext-xform.js`), and the advisory does not touch `v4`. | `exceljs` moves to a newer `uuid`, or is replaced |
| GHSA-238p-pmpm-9mq7, `katex` 0.16.47 through `mermaid` (low; reads inherited properties if `Object.prototype` is already polluted) | The fix is 0.18.2; Mermaid 11 depends on `katex` `^0.16`. A Mermaid major release is in an open Dependabot pull request and is not part of this change. | It needs an existing prototype-pollution bug to matter. Mermaid renders only in the browser, on the ERD generator page, with `securityLevel: 'strict'`. | Mermaid is upgraded to a release that depends on `katex` 0.18.2 or later |

Development only (never shipped, not audited in CI):

| Advisory | Why it is still open |
| --- | --- |
| GHSA-ghv9-86vm-4v8m, `cross-spawn` 7.0.6 (critical; command injection when spawning batch files on Windows), through ESLint | The fix, 7.1.0, is not on the npm registry yet (7.0.6 is the newest published). ESLint spawns no user-supplied command. Re-check after the next ESLint or `cross-spawn` release. |
| `vite` 8.2.1 through Vitest (GHSA-587h-7wmj-h5pm high, four moderate, one low; all concern the Vite dev server and its bundled `launch-editor`) | Fixed in 8.2.4. Vitest declares `vite` both as a dependency and a peer, so pnpm keeps the existing resolution and `pnpm update` does not move it. Vitest uses Vite only to transform test files; no dev server runs in `pnpm test` or CI. Fix it by re-resolving `vite` on purpose, or with the Vitest 5 upgrade. |
| `minimatch` 10.2.5 through `eslint-config-next` (GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249; moderate) | The fixes are in `minimatch` 11, outside the range `typescript-estree` allows. Only lint-time glob matching on repository files. |

### Regenerating the lockfile behind a registry mirror

`pnpm-lock.yaml` must hold only package names, versions and integrity hashes.
When the configured registry is a mirror (for example a company proxy whose
metadata points at its own download host), pnpm writes a `tarball:` URL for every
package it resolves, and `tests/unit/ci-workflow.test.ts` then fails. After any
`pnpm install`, `pnpm update` or `pnpm add`, check the lockfile and remove those
fields:

```powershell
Select-String -Path pnpm-lock.yaml -Pattern 'tarball:' | Measure-Object   # must be 0
```

The integrity hashes pnpm records come from the registry's own metadata. For this
change, the 945 packages present both before and after have byte-identical
`resolution` lines, and CI installs with `--frozen-lockfile` from the public
registry, which rejects any package whose hash differs.

### The managed apps builder lockfile

`tools/managed-apps/build/package-lock.json` (used only by the optional managed
apps worker's Docker image, see [managed-apps-worker.md](managed-apps-worker.md))
used to resolve all 32 packages from a Microsoft Azure Artifacts feed
(`ms-feed-25.pkgs.visualstudio.com/1es-public`) with SHA-1 hashes. That feed is
readable without credentials from the network this was checked on, and the same
tarballs are on the public npm registry. It now resolves from
`https://registry.npmjs.org` with SHA-512 hashes. Proof, for each of the 32
packages: the tarball downloaded from the feed hashes to the SHA-512 recorded by
the npm registry, and that record carries a valid npm registry signature (ECDSA
over `name@version:integrity`, checked offline with npm's published signing
keys); the file contents also match the public package as indexed by jsDelivr.
`npm ci --omit=dev --ignore-scripts` succeeds from the rewritten lockfile. The
builder therefore needs no Microsoft-internal credentials. Not verified: a
download from `registry.npmjs.org` itself, which this network blocks (CI does not
build this image).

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

`.gitleaks.toml` keeps the default rules and adds only three exemptions, each tied
to one file and to the exact line shape that triggers it, so a real secret added
to the same file is still reported:

- `extraction-manifest.json`: lines that are a source path mapped to a SHA-256 file hash.
- `src/lib/ppToken.ts`: the two lines that hold Microsoft's public Power Platform and Power Apps first-party application ID GUIDs.
- `tests/unit/solution-analysis-package.test.ts`: the one line that defines a fictional marker string the test plants as a secret default and asserts never appears in any output.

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
