# Bundled brand and icon assets, and trademarks

This page records which third-party brand and icon assets are in the repository, where they came from, and what their publishers' current terms say. It is a factual inventory for maintainers and anyone who forks the project. It is **not legal advice**, and it does not grant any rights. Terms below were read on 2026-12-03 and can change; follow the linked source for the current wording.

## Trademark notice

This is an unofficial community project. It is not affiliated with, endorsed by, or supported by Microsoft, ServiceNow, Databricks, or any other company named here.

Microsoft, Azure, Power Platform, Power Apps, Power Automate, Power BI, Power Pages, Copilot Studio, Dataverse, Dynamics 365, Microsoft 365, Microsoft Entra, Microsoft Fabric, Microsoft Purview, Microsoft Intune, Microsoft Teams, and related names and logos are trademarks of the Microsoft group of companies. ServiceNow is a trademark of ServiceNow, Inc. Databricks is a trademark of Databricks, Inc. All other names and logos belong to their owners. Names and logos appear only to identify the products the portal administers.

Microsoft's guidance for a footnote like this is in its [Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks).

The MIT license in [LICENSE](../LICENSE) covers this project's own code and documentation. It cannot relicense third-party marks or icons, which stay under their owners' terms.

## What the code actually uses

A search of every tracked text file for each file name under `public/` found references to only four distinct assets:

| File | Used for |
| --- | --- |
| `public/PowerPlatform_scalable.svg` | Browser tab icon (`src/app/layout.tsx`) and the header icon (`PowerPlatformIcon.tsx`) |
| `public/azure-logo.svg` | `AzureIcon.tsx` |
| `public/m365.svg` | `Microsoft365Icon.tsx` |
| `public/teams.svg` | The Teams chat link on the Apps pages |

The other 865 tracked files under `public/` are not referenced by name anywhere in the repository. This search cannot see a path assembled at runtime, so treat "unreferenced" as "no reference found", and confirm before deleting anything.

## Inventory and terms by asset family

Classification is a plain reading of the published terms, not a legal conclusion:

- **Terms appear to permit**: the source states a use that covers shipping the file.
- **Unclear**: the published terms cover a narrower use (for example diagrams and documentation), or the source or terms could not be confirmed.
- **Likely not redistributable**: the published terms say a license or permission is needed first.

| Family | Location and size | Source and terms | Classification |
| --- | --- | --- | --- |
| Azure architecture icons | `public/icons/azure/**`: 675 SVGs in 29 category folders (for example `compute`, `networking`, `identity`, `other`) | [Azure icons](https://learn.microsoft.com/en-us/azure/architecture/icons/). Terms: "Microsoft permits the use of these icons in architectural diagrams, training materials, or documentation. You can copy, distribute, and display the icons only for the permitted use unless granted explicit permission by Microsoft. Microsoft reserves all other rights." Also: "Don't use Microsoft product icons to represent your product or service." Download requires accepting the terms. | Unclear. Not referenced by code. |
| Power Platform and Dynamics 365 product icons | 36 files named `*_scalable.svg` (for example `PowerApps_scalable.svg`, `CopilotStudio_scalable.svg`, `Dynamics365_scalable.svg`), present in both `public/` and `public/icons/` | [Power Platform icons](https://learn.microsoft.com/en-us/power-platform/guidance/icons) and [Dynamics 365 icons](https://learn.microsoft.com/en-us/dynamics365/get-started/icons). Same permitted-use wording as above, plus "Don't use Microsoft product icons to represent your product or service." | Unclear. Only `PowerPlatform_scalable.svg` is referenced (favicon and header icon). |
| Microsoft 365 and productivity app icons | `Word`, `Excel`, `PowerPoint`, `Outlook`, `OneNote`, `Access`, `Project`, `Visio`, `Bookings`, `forms`, `planner`, `stream`, `loop`, `viva`, `onedrive`, `sharepoint`, `teams`, `exchange`, `m365`, `clipchamp`, and similar `.svg` files | [Microsoft 365 architecture icons](https://learn.microsoft.com/en-us/microsoft-365/solutions/architecture-icons-templates) (an archived page; same permitted-use wording). General rule in the [Microsoft Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks): "our logos, app and product icons, illustrations, photographs, videos, and designs can never be used without an express license", and "Don't use Microsoft's logos, icons, or designs, in any manner" without a written license or another published guideline. | Unclear for the icon-set files. Likely not redistributable where only the general guideline applies. `m365.svg` and `teams.svg` are referenced. |
| Other Microsoft product logos | `Windows.svg`, `edge.svg`, `defender.svg`, `purview.svg`, `intune.svg`, `10329-icon-service-Intune.svg`, `graph.svg`, `copilot.svg`, `Visual Studio.svg`, `vscode.svg` | No icon-set terms page was found for most of these in this review, so the Trademark and Brand Guidelines quoted above apply. VS Code has its own [icon usage guidelines](https://code.visualstudio.com/brand): using the icon in documentation, tutorials, blog posts, and news articles is fine; "Using the icon to identify or promote your own product, service, application, VS Code extension, blog, podcast, newsletter, video, channel, etc." is not. | Likely not redistributable (VS Code: unclear). Not referenced by code. |
| Microsoft Entra and Fabric icons | `entra.svg`, `fabric_48_color.svg` | [Microsoft Entra architecture icons](https://learn.microsoft.com/en-us/entra/architecture/architecture-icons) (same permitted-use wording, plus "Don't use Microsoft product icons in Marketing communications") and [Microsoft Fabric icons](https://learn.microsoft.com/en-us/fabric/fundamentals/icons) (same wording; also published as an npm package and on GitHub). | Unclear. Not referenced by code. |
| Databricks icon | `databricks.svg` (18x18, Azure icon-set style) | Most likely the Azure Databricks service icon from the Azure icon set (not recorded). Databricks publishes its own [brand guidelines](https://brand.databricks.com/guidelines); the page did not render text for this review, and a search excerpt says not to "edit, change, distort, recolor, or reconfigure" the logo. | Unclear. Not referenced by code. |
| ServiceNow logo | `sn-logo-white.png` | ServiceNow's [Corporate Logo Usage Guidelines](https://www.servicenow.com/in/logousage.html) page could not be fetched for this review (HTTP 403). A search excerpt of that page says ServiceNow "cannot accommodate all requests" for logo use and asks outside parties to submit a request form describing their relationship and use. | Likely not redistributable without ServiceNow's permission, based on that excerpt only. Read the page before relying on it. Not referenced by code. |
| Icons with no recorded source | `siteicon.png` (blue square with a heartbeat line), `sklogo.svg` (Inkscape drawing), `copilot.svg`, `copilot.png` (0 bytes) | Origin and license were not recorded in the repository and could not be determined from the files. | Unclear. Not referenced by code. |
| Generic or starter files | `file.svg`, `globe.svg`, `window.svg` (match the create-next-app starter assets), `todo.svg`, `sample-logo.svg`, `techcommunity.svg` (plain shapes with no brand mark) | No third-party mark is visible. Provenance of the first three is inferred from their content, not recorded. | Terms appear to permit. |
| Duplicates | `public/icons/*.svg`: 94 files that are byte-for-byte copies of files in `public/` | Same as the originals. | Same as the originals. |
| Fictional-brand assets | None found. A search of tracked files for "Zava" found no match. | The earlier README and site screenshots show a "Zava" logo that was loaded at run time from a demo tenant's organizational branding, not committed as a file. Screenshots are owned by the screenshots work and are not covered here. | Not applicable. |
| Product screenshots | `docs/images/*.png` | Show the portal itself, which can include Microsoft logos and names. Microsoft's guidance on screenshots is on its [permissions page](http://www.microsoft.com/permissions). | Unclear. Being replaced separately. |

## Assets loaded at run time (not bundled)

The portal's pages request connector icons from the Microsoft CDN host `connectoricons-prod.azureedge.net` in the user's browser. Those images are not stored in this repository.

## Options for the maintainer

These are described, not implemented. Whichever is chosen, make the change in its own commit so it can be reviewed.

1. **Remove what is unused.** Deleting the 865 unreferenced files changes no behavior and removes most of the exposure. Re-run the reference search first.
2. **Replace the four referenced files** (`PowerPlatform_scalable.svg`, `azure-logo.svg`, `m365.svg`, `teams.svg`) with text labels, generic glyphs from the project's own icon library (`@heroicons/react`), or an original favicon, so the repository ships no Microsoft marks.
3. **Ask for permission** from the owners for any mark that is kept (Microsoft through its trademark contact named on the guidelines page; ServiceNow through its logo request form), and record the answer here.
4. **Fetch at build time instead of committing.** Microsoft's icon downloads sit behind an "I agree to the above terms" step, so an unattended download script may not satisfy them. Treat this option as needing the same review as the others.

## Other attribution

- Dependency licenses: [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).
- The Contoso name used in examples is Microsoft's fictitious company name.
