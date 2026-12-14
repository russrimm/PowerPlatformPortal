# Solution analysis rule catalog

Every finding in the solution analysis report comes from one of the rules below.
Rule IDs are stable. The catalog lives in
`src/lib/power-platform/solution-analysis/rules.ts`, and a test keeps this page
in step with it. Analyzer version **2.0.0**, rule set version
**2026.12.1**.

## How to read it

- **Severity** is the default. A rule can raise or lower it for a specific
  finding, and the report shows the severity of each finding.
- **Confidence** says how sure the analyzer is. A rule marked *heuristic* infers a
  problem from patterns and cannot prove it, so it is never reported as high
  confidence. Whether a query is delegable, for example, depends on the data
  source, so delegation findings are heuristics. Open the linked page to confirm
  before you change anything.
- **Documentation** is the Microsoft Learn page the rule is based on. Thresholds
  that are the analyzer's own choice (not a Microsoft limit) say so in "What it
  checks".
- Findings that repeat at the same location are collapsed into one with a count.
  Each rule reports at most 25 findings per app, and the report keeps at most
  1,500 findings. Anything omitted is counted in the report.
- A rule only runs when the data it needs was read. A missing source is shown in
  the report's coverage table. It is never a pass.

## Health scores

A category score is `max(0, 100 - sum of (severity weight x confidence factor))`
over the findings in that category. Severity weights: critical 20,
high 10, medium 4, low 1. Confidence factors: high
1, medium 0.6, low 0.3. A category that was not analyzed has no score.

## Rules

| Rule ID | Category | Severity | Confidence | What it checks | Why it matters | Documentation |
| --- | --- | --- | --- | --- | --- | --- |
| `ALM-001` | alm | high | high | Dataverse (RetrieveMissingDependencies) or solution.xml reports a required component that is not in the target. | Importing or upgrading fails or leaves components broken when a required component is missing. | [Microsoft Learn](https://learn.microsoft.com/power-platform/alm/solution-concepts-alm) |
| `ALM-002` | alm | low | high | The solution is unmanaged. | Unmanaged solutions are for development. Managed solutions are recommended for deployment to test and production. | [Microsoft Learn](https://learn.microsoft.com/power-platform/alm/solution-concepts-alm) |
| `ALM-003` | alm | low | high | The solution has patches, or a holding solution exists for a staged upgrade. | A pending patch or upgrade can leave the environment with mixed versions until it is applied or deleted. | [Microsoft Learn](https://learn.microsoft.com/power-platform/alm/create-patches-simplify-solution-updates) |
| `CONN-001` | connections | high | high | connectionreference.connectionid is empty in this environment. | Flows and apps that use it fail until a connection is bound. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/create-connection-reference) |
| `CONN-002` | connections | medium | high | connectionreference.statecode is not Active. | An inactive reference cannot be used by flows or apps. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/create-connection-reference) |
| `CONN-003` | connections | low | medium (heuristic) | A flow uses a custom connector or an HTTP action. | These can need premium licensing and extra review (authentication, endpoint ownership). | [Microsoft Learn](https://learn.microsoft.com/power-platform/admin/powerapps-flow-licensing-faq) |
| `CONN-004` | connections | medium | high | A flow connection uses an embedded runtime source, or has no connection reference logical name. | Embedded connections store credentials in the solution and do not move between environments. A missing reference name forces manual rebinding after import. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/create-connection-reference) |
| `ENG-001` | engine | medium | medium (heuristic) | Properties.json AppPreviewFlagsKey lists one or more feature flags. | Preview and experimental features are not generally available and should not be used in production. A listed flag can also be one that has since reached general availability. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/working-with-experimental-preview) |
| `ENV-001` | environment | high | high | No default value and no current value in this environment (non-secret, required to run). | Apps and flows that read the variable fail or behave unexpectedly until a value is set. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables) |
| `ENV-002` | environment | low | high | A non-secret variable has a current value that is different from its default. | This is normal for environment-specific settings. It is listed so you can confirm the override is intended. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables) |
| `ENV-003` | environment | low | low (heuristic) | No app formula or flow definition in the package mentions the variable schema name or display name. | An unused definition adds clutter and can hide a broken reference. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables) |
| `ENV-004` | environment | critical | high | A secret-type variable has a default value in the package. | The default travels inside the solution export. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets) |
| `ENV-005` | environment | high | medium (heuristic) | A variable whose name suggests a secret is stored as plain text. | Plain text values are readable by anyone who can read the variable. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets) |
| `ENV-006` | environment | medium | medium (heuristic) | A flow action or parameter contains a URL, GUID or email address literal. | Literals pin the flow to one environment, site or person. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables) |
| `FLW-PERF-001` | flows | medium | medium (heuristic) | Apply to each with very high concurrency, or loops nested inside loops. | Nested loops multiply runs and counts against flow limits. High concurrency can hit throttling. | [Microsoft Learn](https://learn.microsoft.com/power-automate/limits-and-config) |
| `FLW-PERF-002` | flows | medium | low (heuristic) | An Apply to each whose items come from a list action that has no $top (Top Count) and no $filter. | Looping over every row of a large table is slow and can exceed flow limits. | [Microsoft Learn](https://learn.microsoft.com/power-automate/limits-and-config) |
| `FLW-PERF-003` | flows | low | low (heuristic) | Two or more consecutive connector or HTTP actions where the second does not use the first action output. | Independent actions can run in parallel branches, which shortens the run. | [Microsoft Learn](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/implement-parallel-execution) |
| `FLW-PERF-004` | flows | low | low (heuristic) | A Dataverse row trigger with no filter expression and no filter columns. | Without filters the flow runs for every change, including ones you do not care about. | [Microsoft Learn](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/optimize-power-automate-triggers) |
| `FLW-REL-001` | flows | medium | medium (heuristic) | No explicit retry policy, retry disabled on an external call, or no action that runs after a failure. | Transient failures and throttling are common. Without handling, one failure ends the run. | [Microsoft Learn](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/error-handling) |
| `FLW-SCHEMA-001` | flows | high | high | Missing triggers or actions, an invalid definition, or runAfter that points at an unknown action or status. | The flow may not run, or may not run in the order you expect. | [Microsoft Learn](https://learn.microsoft.com/power-automate/limits-and-config) |
| `FLW-SEC-001` | flows | high | medium (heuristic) | A request (HTTP) trigger, or an action that handles sensitive data without Secure inputs and outputs. | Run history shows inputs and outputs to people who can read the flow runs. | [Microsoft Learn](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/error-handling) |
| `FLW-STATE-001` | publishing | medium | high | workflow.statecode is Draft or Suspended. | A flow that is off does not run. Cloud flows have no separate publish date; the state is the signal. | [Microsoft Learn](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/understand-benefits-solution-aware-flows) |
| `FX-ACC-001` | accessibility | medium | medium (heuristic) | An icon, image or shape that has OnSelect but no AccessibleLabel. | Screen readers announce AccessibleLabel. Without it the control has no name. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/accessible-apps) |
| `FX-ACC-002` | accessibility | medium | high | A TabIndex property set to a number above 0. | Microsoft recommends 0 (interactive) or -1 (not focusable) and letting layout order drive the tab order. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/accessible-apps) |
| `FX-DELEG-001` | delegation | high | medium (heuristic) | Len, Trim, TrimEnds or Text() used inside the predicate of Filter, LookUp, Sort, SortByColumns or Search. | If any part of a query is not delegable, Power Apps does not delegate any of it. It reads only the first rows up to the data row limit (500 by default) and can return incomplete results. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/connections/connection-common-data-service#power-apps-delegable-functions-and-operations-for-dataverse) |
| `FX-DELEG-002` | delegation | medium | medium (heuristic) | Collect or ClearCollect whose source is a bare data source name from the app (no Filter, FirstN or other narrowing). | Collections are best for small data. Copying a whole table reads at most the data row limit and keeps it in memory, which delays screens and can truncate silently. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/fast-app-page-load) |
| `FX-ENV-001` | environment | medium | medium (heuristic) | A string literal that is a URL, GUID or email address. | Literals pin the app to one environment, tenant or person, so the solution does not move cleanly between environments. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables) |
| `FX-ERR-001` | formula | medium | low (heuristic) | Patch, SubmitForm, Remove, RemoveIf, UpdateIf or Collect against a data source in a formula with no IfError, IsError or Errors. | A failed write is silent to the user unless the formula checks for errors. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/error-handling) |
| `FX-PERF-001` | performance | medium | high | App.OnStart contains Set, Collect, ClearCollect or other data calls. | OnStart runs in order before the first screen shows, so every call adds to start-up time and limits optimizations. | [Microsoft Learn](https://learn.microsoft.com/power-apps/guidance/coding-guidelines/code-optimization#optimize-app-onstart) |
| `FX-PERF-002` | performance | medium | high | App.OnStart calls Navigate. | App.StartScreen picks the first screen declaratively without waiting for OnStart to finish. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/reference/object-app#startscreen-property) |
| `FX-PERF-003` | performance | medium | medium (heuristic) | Two or more Collect, ClearCollect, LookUp, Filter or connector calls in one behavior formula without Concurrent. | Calls chained with a semicolon can wait for each other. Concurrent starts independent calls together so users wait for the slowest one, not the sum. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/reference/function-concurrent) |
| `FX-PERF-004` | performance | medium | medium (heuristic) | LookUp, Filter, CountRows, Sum or CountIf in a property of a control inside a gallery. | A formula inside a gallery template runs once per visible row, which multiplies data calls (an N+1 pattern). | [Microsoft Learn](https://learn.microsoft.com/power-apps/guidance/coding-guidelines/code-optimization#optimize-app-onstart) |
| `FX-PERF-005` | performance | low | high | The same LookUp, Filter, CountRows or Sum call text appears three or more times in one formula. | Each repeat can trigger another evaluation or data call. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/reference/function-with) |
| `FX-READ-001` | formula | low | high | If calls nested four or more levels deep. | Deep nesting is hard to read and review. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/reference/function-if) |
| `FX-READ-002` | formula | low | high | A single formula longer than 1,500 characters. | Long formulas are hard to test and reuse, and are re-parsed by Studio on every change. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/reference/object-app#formulas-property) |
| `FX-SEC-001` | security | critical | medium (heuristic) | A string literal that looks like a key, token or password (shape and entropy, or a secret-named neighbor). | Formulas ship inside the app package. Anyone who can open the package can read the literal. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets) |
| `FX-SEC-002` | security | high | high | A string literal that starts with http:// (excluding localhost). | Traffic and any token on a cleartext connection can be intercepted. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables) |
| `FX-SEC-003` | security | high | low (heuristic) | A string literal with a SQL keyword that is concatenated with & or Concat. | Concatenating user input into SQL text invites injection. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/delegation-overview) |
| `FX-STATE-001` | formula | low | low (heuristic) | More than 40 Set or UpdateContext calls in one app. | Variables are mutable state that is hard to trace. Values derived from data are easier to keep correct as named formulas. | [Microsoft Learn](https://learn.microsoft.com/power-platform/power-fx/variables) |
| `PERF-001` | performance | low | high | The app Data row limit is above 500. | A higher limit makes every non-delegable query read more rows. Larger result sets can hurt performance. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/delegation-overview) |
| `PERF-002` | performance | medium | medium (heuristic) | Embedded media files of 1 MB or more, or more than 10 MB of media in total. | Embedded media ships in the app package and is downloaded when the app starts. Microsoft recommends retrieving media from data sources. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/app-performance-considerations) |
| `PERF-003` | performance | low | low (heuristic) | A screen with more than 300 controls (an analyzer threshold, not a Microsoft limit). | Large numbers of controls and formulas slow Studio and can slow runtime performance. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/working-with-large-apps) |
| `PERF-004` | performance | low | low (heuristic) | More than 15 data sources in one app (an analyzer threshold, not a Microsoft limit). | Adding many data sources can cause timing and throttling problems. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/fast-app-page-load) |
| `PUB-001` | publishing | medium | medium (heuristic) | canvasapp.lastmodifiedtime is later than canvasapp.lastpublishtime. | Users run the last published version. Saved changes are not visible to them until the app is published. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/save-publish-app) |
| `PUB-002` | publishing | medium | medium (heuristic) | appmodule.modifiedon is later than appmodule.publishedon. | Users see the published app. Unpublished changes are not visible to them. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/model-driven-apps/validate-app) |
| `PUB-003` | publishing | medium | medium (heuristic) | bot.modifiedon is later than bot.publishedon. | Channels serve the last published version of the agent. | [Microsoft Learn](https://learn.microsoft.com/microsoft-copilot-studio/publication-fundamentals-publish-channels) |
| `PUB-004` | publishing | low | high | A canvas app, model-driven app or agent has a modified time and no published time. | Nobody can run it until it is published. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/save-publish-app) |
| `SEC-001` | security | critical | medium (heuristic) | Secret-named parameters, inline tokens, embedded connections and secret-like values in flows and web resources. | Credentials in a solution export are readable by anyone who can read the package. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets) |
| `SEC-002` | security | high | high | A flow contains an http:// URL (excluding localhost and schema URLs). | Traffic on a cleartext connection can be intercepted. | [Microsoft Learn](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/error-handling) |
| `TH-CLASSIC-001` | theme | low | low (heuristic) | More than half of the controls use classic templates rather than PCF-based (modern) templates. | Modern controls follow the app theme (App.Theme) and are the direction for new apps. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/controls/modern-controls/overview-modern-controls) |
| `TH-COLOR-001` | theme | low | high | Color properties set to RGBA, ColorValue or Color.X literals, with few or no theme or named-formula references. | Hard-coded colors do not follow a theme change and are easy to make inconsistent. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/controls/modern-controls/modern-theming) |
| `TH-CONTRAST-001` | accessibility | medium | high | A control whose Color and Fill (or Hover/Pressed pair) are both opaque literals and whose WCAG contrast ratio is below 4.5:1 (3:1 for large text). | Microsoft requires at least 4.5:1 for text and 3:1 for large text so people with low vision can read it. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/accessible-apps-color) |
| `TH-FONT-001` | theme | low | medium (heuristic) | More than three font families or more than eight font sizes set by literals. | Inconsistent type makes an app look unfinished and is harder to maintain. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/controls/modern-controls/modern-theming) |
| `TH-LAYOUT-001` | theme | low | high | Scale to fit or Lock orientation is on in the app settings. | A fixed canvas that scales cannot reflow, and low-vision users who zoom cannot use it without scrolling back and forth. | [Microsoft Learn](https://learn.microsoft.com/power-apps/maker/canvas-apps/create-responsive-layout) |

## Not assessed

- **Current Power Apps version.** Microsoft Learn does not publish a current
  document or client version number, so the report shows the version fields as
  stored and never calls an app old by number. See
  [Change authoring version for Power Apps Studio](https://learn.microsoft.com/power-apps/maker/canvas-apps/studio-versions).
- **Dark mode.** Microsoft Learn does not document a dark-mode setting for canvas
  apps, so it is not assessed.
- **Custom pages** are not separately identified in the package or the tables
  read, so they appear only as canvas apps where the data supports it.
- **Web resource publish time.** Dataverse documents a modified time for web
  resources but no published time.
- **Power Apps checker.** The documented
  [Power Apps checker web API](https://learn.microsoft.com/power-platform/alm/checker-api/overview)
  analyzes a solution package on a Microsoft service. It is not part of this
  analysis, so nothing is uploaded to it. It is a possible follow-up.
