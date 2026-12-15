// Centralised constants for the Power Platform inventory (Resource Query) API.
//
// Source of truth for the supported `api-version` value:
//   https://github.com/MicrosoftDocs/power-platform/blob/main/power-platform/admin/inventory-api.md
//
// The weekly workflow at `.github/workflows/sync-tenant-settings.yml` runs
// `scripts/sync-inventory-api-version.mjs`, which scrapes the upstream doc and
// updates `INVENTORY_API_VERSION` below in place when Microsoft publishes a new
// supported version. Do NOT change the format of the literal below — the sync
// script matches the exact line shape `export const INVENTORY_API_VERSION = '...'`.
//
// The doc currently shows:
//   POST {PowerPlatformAPI url}/resourcequery/resources/query?api-version=2024-10-01

export const INVENTORY_API_BASE = 'https://api.powerplatform.com'

// Last-known supported api-version from the Microsoft Learn inventory-api doc.
// __INVENTORY_API_VERSION_BEGIN__
export const INVENTORY_API_VERSION = '2024-10-01'
// __INVENTORY_API_VERSION_END__

/**
 * Full URL for the Power Platform inventory query endpoint, including the
 * current `api-version` parameter. Prefer this constant over string-concatenating
 * the URL inline so weekly sync can keep every caller on the right version.
 */
export const INVENTORY_QUERY_URL =
  `${INVENTORY_API_BASE}/resourcequery/resources/query?api-version=${INVENTORY_API_VERSION}` as const

/**
 * Build the inventory query URL against an explicit base host (e.g. a regional
 * endpoint passed in via env var) while still using the centrally tracked
 * api-version.
 */
export function buildInventoryQueryUrl(baseUrl: string = INVENTORY_API_BASE): string {
  return `${baseUrl.replace(/\/+$/, '')}/resourcequery/resources/query?api-version=${INVENTORY_API_VERSION}`
}

/**
 * Resource types that participate in Power Platform Inventory "Last Used" tracking
 * via the `microsoft.powerplatformusage/usages` resource type. Keep in sync with
 * the LAST_USED_RESOURCE_TYPES list in inventory-reports/[reportId]/route.ts.
 */
export const LAST_USED_TRACKED_TYPES = [
  'microsoft.powerapps/canvasapps',
  'microsoft.powerapps/modeldrivenapps',
  'microsoft.powerapps/codeapps',
  'microsoft.powerapps/apps',
  'microsoft.powerautomate/cloudflows',
  'microsoft.powerautomate/agentflows',
  'microsoft.powerautomate/m365agentflows',
  'microsoft.copilotstudio/agents',
] as const

/**
 * Left-outer join clause that enriches a PowerPlatformResources row with its
 * `microsoft.powerplatformusage/usages.properties.lastUsed` timestamp. The join
 * matches the inventory row `name` (resource GUID) against the usage row
 * `properties.resourceId`. Splice this immediately after the type `where` clause
 * of a per-resource query; the resulting row gains a top-level `lastUsed` field
 * (datetime, null when no usage record exists).
 *
 * Source: https://learn.microsoft.com/en-us/power-platform/admin/inventory-api#last-used-feature
 */
export const LAST_USED_JOIN_CLAUSE = Object.freeze({
  $type: 'join',
  JoinKind: 'leftouter',
  RightTable: {
    TableName: 'PowerPlatformResources',
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'in~',
        // The live inventory reports `usagerecords`; the Learn text names `usages`. Matching either keeps
        // Last used populated whichever name a tenant's inventory emits.
        Values: ["'microsoft.powerplatformusage/usages'", "'microsoft.powerplatformusage/usagerecords'"],
      },
      {
        $type: 'project',
        FieldList: [
          'usageResourceId = tostring(properties.resourceId)',
          'lastUsed = todatetime(properties.lastUsed)',
        ],
      },
    ],
  },
  LeftColumnName: 'name',
  RightColumnName: 'usageResourceId',
})
