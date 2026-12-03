# Brand and icon assets, and trademarks

This page records which brand and icon assets the repository ships, which it used to ship and why they were removed, and what the publishers' terms said when they were reviewed. It is a factual record for maintainers and anyone who forks the project. It is **not legal advice**, and it does not grant any rights. Terms below were read on 2026-12-03 and can change; follow the linked source for the current wording.

## Trademark notice

This is an unofficial community project. It is not affiliated with, endorsed by, or supported by Microsoft, ServiceNow, Databricks, or any other company named here.

Microsoft, Azure, Power Platform, Power Apps, Power Automate, Power BI, Power Pages, Copilot Studio, Dataverse, Dynamics 365, Microsoft 365, Microsoft Entra, Microsoft Fabric, Microsoft Purview, Microsoft Intune, Microsoft Teams, and related names and logos are trademarks of the Microsoft group of companies. ServiceNow is a trademark of ServiceNow, Inc. Databricks is a trademark of Databricks, Inc. All other names and logos belong to their owners. Product names appear in text only to identify the products the portal administers.

Microsoft's guidance for a footnote like this is in its [Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks).

The MIT license in [LICENSE](../LICENSE) covers this project's own code and documentation. It cannot relicense third-party marks or icons, which stay under their owners' terms.

## What the repository ships

The repository ships no third-party brand or icon files.

| Asset | Origin | Used for |
| --- | --- | --- |
| `public/portal-icon.svg` | Drawn for this project (four rounded tiles on a blue square). Covered by the project's MIT license. | Browser tab icon (`src/app/layout.tsx`) |
| `src/app/components/PowerPlatformIcon.tsx` | Inline SVG drawn for this project (four outlined tiles). | Navigation icon for the Power Platform area |
| `src/app/components/RobotIcon.tsx` | Inline SVG drawn for this project. | Navigation icon for agents |
| Other interface icons | [`@heroicons/react`](https://github.com/tailwindlabs/heroicons) (MIT), a dependency listed in [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md). | Buttons, navigation, status marks (including the chat glyph on the Teams chat links) |

Everything in `public/` is served as-is to every visitor, so the repository keeps `public/` to the one file above. A test, `tests/unit/public-assets.test.ts`, fails when a file appears under `public/` without being listed in its allowlist, when code references a `public/` file that does not exist, when an asset path is assembled at run time, or when code reads the `public` directory from the file system.

### Assets loaded at run time (not bundled)

These are fetched in the user's browser (or through Microsoft Graph) while the portal runs. None is stored in this repository.

- **Connector icons** come from the Microsoft CDN host `connectoricons-prod.azureedge.net`, requested by the user's browser.
- **The organization logo** in the page header is the banner logo from your tenant's Entra organizational branding, requested from Microsoft Graph with the signed-in user's token (`/api/graph/organizational-branding/logo`). It is shown only when your tenant has configured one.
- **User photos** in the account menu and profile page come from Microsoft Graph.

## What was removed, and why

Earlier revisions of the repository carried 872 files under `public/`: Microsoft and other vendors' logos and icon sets, all added in one early commit. A search found the application used none of them except four files, and those four had simple replacements. The unused files were deleted, one commit per family, so each can be reviewed or reverted on its own.

How "unused" was established: every tracked text file was searched for each file's name and its path under `public/`; the source tree, tests, tools, scripts, workflows, configuration, documentation, CSS, and the public site were searched for root-relative asset paths, template-literal and concatenated paths, CSS `url()`, `next/image` sources, favicon, manifest, Open Graph, `robots`, and sitemap references, `import.meta.url` and `require.context` use, and file system reads of the `public` directory. The only references were to four files: `PowerPlatform_scalable.svg` (the tab icon in `src/app/layout.tsx` and `PowerPlatformIcon.tsx`), `azure-logo.svg` and `m365.svg` (used only by `AzureIcon.tsx` and `Microsoft365Icon.tsx`, which nothing imported), and `teams.svg` (the Teams chat links on the Apps pages). The navigation item type has an optional `iconSrc` field, but no code sets it, so it never pointed into `public/`. This search cannot see a path built from data at run time that lives outside the repository, so a fork with its own code should repeat it.

Classification is a plain reading of the published terms, not a legal conclusion:

- **Terms appear to permit**: the source states a use that covers shipping the file.
- **Unclear**: the published terms cover a narrower use (for example diagrams and documentation), or the source or terms could not be confirmed.
- **Likely not redistributable**: the published terms say a license or permission is needed first.

| Family (files removed, copies included) | Source and terms | Classification when removed |
| --- | --- | --- |
| Azure architecture icon set: `public/icons/azure/**` (675 SVGs in 29 category folders) | [Azure icons](https://learn.microsoft.com/en-us/azure/architecture/icons/). Terms: "Microsoft permits the use of these icons in architectural diagrams, training materials, or documentation. You can copy, distribute, and display the icons only for the permitted use unless granted explicit permission by Microsoft. Microsoft reserves all other rights." Also: "Don't use Microsoft product icons to represent your product or service." Download requires accepting the terms. | Unclear |
| Azure service icons and logo in `public/` and `public/icons/` (47 SVGs, for example `Azure Functions.svg`, `Logic Apps.svg`, `azure-logo.svg`), and the unused `AzureIcon.tsx` | Same Azure icon terms. | Unclear |
| Power Platform and Dynamics 365 product icons (72 files: 36 `*_scalable.svg` files, each in `public/` and `public/icons/`) | [Power Platform icons](https://learn.microsoft.com/en-us/power-platform/guidance/icons) and [Dynamics 365 icons](https://learn.microsoft.com/en-us/dynamics365/get-started/icons). Same permitted-use wording, plus "Don't use Microsoft product icons to represent your product or service." | Unclear |
| Microsoft 365 app icons (40 files: Word, Excel, PowerPoint, Outlook, OneNote, Teams, SharePoint, OneDrive, and others, in both locations), and the unused `Microsoft365Icon.tsx` | [Microsoft 365 architecture icons](https://learn.microsoft.com/en-us/microsoft-365/solutions/architecture-icons-templates) (an archived page; same permitted-use wording). General rule in the Microsoft Trademark and Brand Guidelines: "our logos, app and product icons, illustrations, photographs, videos, and designs can never be used without an express license", and "Don't use Microsoft's logos, icons, or designs, in any manner" without a written license or another published guideline. | Unclear for the icon-set files. Likely not redistributable where only the general guideline applies. |
| Other Microsoft product logos, and Entra and Fabric icons (23 files: Windows, Edge, Defender, Purview, Intune, Microsoft Graph, Copilot, Visual Studio, Visual Studio Code, Entra, Fabric) | No icon-set terms page was found for most of these, so the Trademark and Brand Guidelines quoted above apply. VS Code has its own [icon usage guidelines](https://code.visualstudio.com/brand): using the icon in documentation, tutorials, blog posts, and news articles is fine; "Using the icon to identify or promote your own product, service, application, VS Code extension, blog, podcast, newsletter, video, channel, etc." is not. [Microsoft Entra architecture icons](https://learn.microsoft.com/en-us/entra/architecture/architecture-icons) and [Microsoft Fabric icons](https://learn.microsoft.com/en-us/fabric/fundamentals/icons) use the same diagram and documentation wording (Entra adds "Don't use Microsoft product icons in Marketing communications"). | Likely not redistributable (VS Code, Entra, Fabric: unclear) |
| Databricks icon (`databricks.svg`, 2 files) | Most likely the Azure Databricks service icon from the Azure icon set (not recorded). Databricks publishes its own [brand guidelines](https://brand.databricks.com/guidelines); the page did not render text for this review, and a search excerpt says not to "edit, change, distort, recolor, or reconfigure" the logo. | Unclear |
| ServiceNow logo (`sn-logo-white.png`, 1 file) | ServiceNow's [Corporate Logo Usage Guidelines](https://www.servicenow.com/in/logousage.html) page could not be fetched for this review (HTTP 403). A search excerpt of that page says ServiceNow "cannot accommodate all requests" for logo use and asks outside parties to submit a request form describing their relationship and use. | Likely not redistributable without ServiceNow's permission, based on that excerpt only |
| Icons with no recorded source, and unused starter files (12 files: `siteicon.png`, `sklogo.svg`, `copilot.png` (0 bytes), `file.svg`, `globe.svg`, `window.svg`, `todo.svg`, `sample-logo.svg`, `techcommunity.svg`, and copies) | Origin and license were not recorded in the repository and could not be determined from the files. `file.svg`, `globe.svg`, and `window.svg` match the create-next-app starter assets (inferred from their content). | Unclear |

The count is 872 files removed and one added (`public/portal-icon.svg`). Screenshots live in `docs/images/` and `site/`, not `public/`, and were replaced separately: the README and the public site now show images made from synthetic sample data. The earlier screenshots, which are still in git history, showed an organization logo that was loaded at run time from a demo tenant's organizational branding; it was never committed as a file.

### Git history still contains the removed files

Deleting files does not remove them from git history. Every earlier commit, and every clone or fork made before the removal, still contains all 872 files. Removing them from history would mean rewriting history (for example with `git filter-repo`), which changes every commit ID and affects forks and clones; this change does not do that. Whether to rewrite history before making the repository public is a maintainer decision.

## Adding your own logos and icons to a deployment

The project does not grant rights to any vendor's logos or icons, and its code does not read icon URLs from environment configuration. If you want a logo or icon in your own deployment:

1. **Check the terms for your own use first.** For example, Microsoft's icon sets permit use in diagrams, training materials, and documentation, and say not to use product icons to represent your own product or service; the Microsoft Trademark and Brand Guidelines say logos and product icons need an express license. Other vendors set their own rules. The review above is a starting point, not an answer.
2. **Keep the files out of the project's commits.** Put them in `public/` in your deployment copy and list them in `.git/info/exclude` (local to your clone, never committed) or in your own ignore rules. `tests/unit/public-assets.test.ts` ignores git-ignored files, so the allowlist test still passes.
3. **Reuse the existing names where you can.** The browser tab icon is `/portal-icon.svg`; replacing that one file in your deployment's build output changes it without a code change. The header already shows your tenant's own logo when you configure organizational branding in Microsoft Entra.
4. **If you do commit a file in a fork**, add it to `ALLOWED_PUBLIC_FILES` in `tests/unit/public-assets.test.ts` with a one-line reason (what it is and why you may ship it), so the decision is visible in review.

## Other attribution

- Dependency licenses: [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).
- The Contoso name used in examples is Microsoft's fictitious company name.
