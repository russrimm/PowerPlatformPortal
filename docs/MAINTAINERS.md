# Maintainer guide: recommended repository settings

This page is for the people who maintain a public copy of this repository. It
lists GitHub settings that reduce the risk of a public project and explains
why. They are **recommendations that a maintainer applies manually** in the
GitHub web interface (or with the `gh` CLI). Nothing in this repository changes
a setting by itself, and none of it can be turned on from a pull request.

GitHub's menus and defaults change, so check the linked GitHub documentation if
a name below no longer matches. The portal's own protections are described in
[Dependency updates and secret scanning](SUPPLY-CHAIN.md).

## Contributor workflow protection

These stop a pull request from a fork from running code with your credentials.

- **Fork pull request workflows from outside collaborators.** In Settings, Actions, General, choose **Require approval for all outside collaborators**, so a first-time or outside contributor's workflow run waits for a maintainer to approve it. See [Approving workflow runs from forks](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/approving-workflow-runs-from-public-forks).
- Leave **Send write tokens to workflows from fork pull requests** and **Send secrets and variables to workflows from fork pull requests** **off**. The workflows here use no secrets and only `contents: read`, and they must keep that way.
- Keep the default `GITHUB_TOKEN` permission at **read-only**, and leave **Allow GitHub Actions to create and approve pull requests** off.
- **Require actions to be pinned to a full-length commit SHA.** Every third-party action in `.github/workflows` already is. Turning the setting on makes that a rule rather than a habit. A test also fails if an action is unpinned.
- Consider restricting allowed actions to those GitHub owns plus the specific ones in use (`pnpm/action-setup`), and a shorter log and artifact retention period.
- Never add `pull_request_target` or `workflow_run` workflows that check out or run pull request code. A test fails if one appears.

## Security features

Turn these on under Settings, Advanced Security (called Code security in some views). They are free for public repositories.

| Setting | Why |
| --- | --- |
| **Private vulnerability reporting** | Lets people report a vulnerability privately. [SECURITY.md](../SECURITY.md) points reporters at it. |
| **Dependabot alerts**, **Dependabot security updates**, and grouped security updates | Alerts you to vulnerable dependencies and opens fix pull requests. Security updates are not delayed by the version-update cooldown. The weekly version updates in `.github/dependabot.yml` continue alongside. |
| **Secret scanning** and **push protection** | Blocks a push that contains a recognized credential. The `Scan history for secrets` workflow (gitleaks) stays as defense in depth. |
| **Code scanning with CodeQL** (default setup for JavaScript and TypeScript) | Finds common code vulnerabilities on pull requests and on the default branch. |

## Branch protection or a ruleset for `main`

Create a [ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) (or branch protection rule) for `main` that:

- requires a pull request before merging;
- requires these status checks, using the exact names, which can only be selected after each has run once: `Install, typecheck, lint, test, build`, `Redis integration test`, and `Scan history for secrets` (do not require the Pages workflow);
- blocks force pushes and deletion;
- requires a linear history or squash merges, and conversation resolution;
- requires an up-to-date branch if you want checks to run against the merged result.

A sole maintainer cannot approve their own pull request, so either do not require approvals or allow the maintainer to bypass the rule. Add a second reviewer when the project has one.

Add a `CODEOWNERS` file (this repository has one at [.github/CODEOWNERS](../.github/CODEOWNERS)) so changes to workflows, authentication and authorization code, `SECURITY.md`, and package manifests are routed to a maintainer, and turn on **Require review from Code Owners** once there is more than one maintainer.

## Repository hygiene

- **Delete merged and stale branches**, and turn on **Automatically delete head branches**. Review open Dependabot pull requests rather than leaving stale ones. Pull request refs stay reachable regardless.
- **Features:** turn off the wiki and Projects if unused (a wiki is a separate git repository with its own public history). Keep Issues on, with the templates in `.github/ISSUE_TEMPLATE`. Keep Discussions off unless you plan to moderate them.
- **GitHub Pages:** keep the source set to **GitHub Actions**, not "deploy from a branch", because a branch deploy would publish repository files rather than only the assembled page. Keep the `github-pages` environment limited to `main`.
- **Repository profile:** set a description, topics, and the homepage, and use a social preview image that shows no tenant data.
- **Your account:** turn on "Keep my email addresses private" and "Block command line pushes that expose my email" so future commits do not publish a personal address. Past commits keep the address they were made with.

## After setup

- Open the repository's Insights, Community Standards page and confirm the code of conduct, contributing guide, license, security policy, issue templates, and pull request template are detected.
- Check that required status checks run on a test pull request and that a fork pull request waits for approval.
- Review the Security tab for alerts, and the Actions tab for unexpected runs, on a regular schedule.
