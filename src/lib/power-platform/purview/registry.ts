import type { PurviewSectionId, PurviewTabId } from './types'

/**
 * Catalog of the Purview REST surfaces this portal reads. It is the single
 * source for the status table on the page, the notes shown when Purview refuses
 * a request, and docs/power-platform-api-permissions.md, so what the page says
 * about an API version or a required role cannot drift from what the code calls.
 */

export type PurviewSurface =
  | 'Account data plane'
  | 'Scanning data plane'
  | 'Data Map data plane'
  | 'Metadata policy data plane'
  | 'DevOps policy data plane'
  | 'Workflow data plane'
  | 'Share data plane'
  | 'Unified Catalog'
  | 'Data Estate Health'

export interface SectionDefinition {
  id: PurviewSectionId
  tab: Exclude<PurviewTabId, 'overview'>
  title: string
  description: string
  surface: PurviewSurface
  /** `api-version` sent upstream. */
  apiVersion: string
  maturity: 'ga' | 'preview'
  /** `account` sections follow the selected Data Map account; `tenant` sections always use the tenant endpoint. */
  scope: 'account' | 'tenant'
  /** Purview role the signed-in user needs, as named in Microsoft's documentation. */
  role: string
}

const DATA_READER = 'Data Reader (or Data Curator) on the collections that hold the assets'
const CATALOG_READER = 'Global Catalog Reader (published items); Data Steward or Data Product Owner also see drafts'

export const SECTIONS: readonly SectionDefinition[] = [
  {
    id: 'collections', tab: 'datamap', title: 'Collections', surface: 'Account data plane',
    description: 'The collection hierarchy that groups sources and assets and scopes Data Map access.',
    apiVersion: '2019-11-01-preview', maturity: 'preview', scope: 'account',
    role: 'Collection Admin (the REST tutorial\'s role for the account data plane)',
  },
  {
    id: 'datasources', tab: 'datamap', title: 'Data sources', surface: 'Scanning data plane',
    description: 'Registered sources by kind and collection. Dataverse, Power BI, and Fabric sources are flagged.',
    apiVersion: '2023-09-01', maturity: 'ga', scope: 'account', role: 'Data Source Administrator',
  },
  {
    id: 'scans', tab: 'datamap', title: 'Scans and last runs', surface: 'Scanning data plane',
    description: 'Each scan with its ruleset and the outcome of its last run.',
    apiVersion: '2023-09-01', maturity: 'ga', scope: 'account', role: 'Data Source Administrator',
  },
  {
    id: 'scanning', tab: 'datamap', title: 'Scan configuration', surface: 'Scanning data plane',
    description: 'Custom scan rulesets and classification rules, integration runtimes, key vault connections, and credentials (names only).',
    apiVersion: '2023-09-01', maturity: 'ga', scope: 'account', role: 'Data Source Administrator',
  },
  {
    id: 'assets', tab: 'assets', title: 'Asset estate', surface: 'Data Map data plane',
    description: 'Counts of discovered assets by type, classification, label, and glossary term, from one Data Map search.',
    apiVersion: '2023-09-01', maturity: 'ga', scope: 'account', role: DATA_READER,
  },
  {
    id: 'typedefs', tab: 'glossary', title: 'Type and classification definitions', surface: 'Data Map data plane',
    description: 'Type definitions by category, custom classifications, and the entity types for Dataverse, Power BI, and Fabric.',
    apiVersion: '2023-09-01', maturity: 'ga', scope: 'account', role: DATA_READER,
  },
  {
    id: 'glossary', tab: 'glossary', title: 'Glossary terms (Data Map)', surface: 'Data Map data plane',
    description: 'Classic glossaries and their terms with status. Unified Catalog terms are listed separately.',
    apiVersion: '2023-09-01', maturity: 'ga', scope: 'account', role: DATA_READER,
  },
  {
    id: 'policies', tab: 'governance', title: 'Collection role assignments', surface: 'Metadata policy data plane',
    description: 'How many principals hold each Data Map role on each collection. Principal identities are not shown.',
    apiVersion: '2021-07-01-preview', maturity: 'preview', scope: 'account', role: 'Collection Admin',
  },
  {
    id: 'devops', tab: 'governance', title: 'DevOps policies', surface: 'DevOps policy data plane',
    description: 'Policies that grant SQL performance and security monitoring access through Purview.',
    apiVersion: '2022-11-01-preview', maturity: 'preview', scope: 'account', role: 'Policy Author',
  },
  {
    id: 'workflows', tab: 'governance', title: 'Workflows', surface: 'Workflow data plane',
    description: 'Approval and automation workflows with their triggers.',
    apiVersion: '2023-10-01-preview', maturity: 'preview', scope: 'account',
    role: 'Workflow Admin (the read role is not documented; treat as unverified)',
  },
  {
    id: 'shares', tab: 'governance', title: 'Data shares', surface: 'Share data plane',
    description: 'Sent shares and detached received shares for in-place data sharing.',
    apiVersion: '2023-02-15-preview', maturity: 'preview', scope: 'account',
    role: 'Not documented for reads; shown only if the account allows it',
  },
  {
    id: 'domains', tab: 'catalog', title: 'Governance domains', surface: 'Unified Catalog',
    description: 'Business domains that organize data products, terms, and critical data elements.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant', role: CATALOG_READER,
  },
  {
    id: 'dataProducts', tab: 'catalog', title: 'Data products', surface: 'Unified Catalog',
    description: 'Data products with status, endorsement, subscribers, asset count, and data quality score.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant', role: CATALOG_READER,
  },
  {
    id: 'terms', tab: 'catalog', title: 'Glossary terms (Unified Catalog)', surface: 'Unified Catalog',
    description: 'Business glossary terms by governance domain.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant', role: CATALOG_READER,
  },
  {
    id: 'cdes', tab: 'catalog', title: 'Critical data elements', surface: 'Unified Catalog',
    description: 'Critical data elements with data type and status.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant', role: CATALOG_READER,
  },
  {
    id: 'okrs', tab: 'catalog', title: 'Objectives and key results', surface: 'Unified Catalog',
    description: 'Governance objectives with overall progress against goal.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant', role: CATALOG_READER,
  },
  {
    id: 'catalogPolicies', tab: 'catalog', title: 'Data access policies', surface: 'Unified Catalog',
    description: 'Unified Catalog access policy sets.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant',
    role: 'Data Steward, Data Product Owner, or Governance Domain Owner',
  },
  {
    id: 'dataAssets', tab: 'catalog', title: 'Catalog data assets', surface: 'Unified Catalog',
    description: 'Data assets curated into the Unified Catalog.',
    apiVersion: '2026-03-20-preview', maturity: 'preview', scope: 'tenant', role: CATALOG_READER,
  },
  {
    id: 'health', tab: 'catalog', title: 'Data estate health', surface: 'Data Estate Health',
    description: 'Governance health controls with score against target, and the assessments behind them.',
    apiVersion: '2024-02-01-preview', maturity: 'preview', scope: 'tenant',
    role: 'Data Health Owner or Data Governance Administrator (not documented for reads)',
  },
]

const BY_ID = new Map(SECTIONS.map((section) => [section.id, section]))

export function getSection(id: PurviewSectionId): SectionDefinition {
  const section = BY_ID.get(id)
  if (!section) throw new Error(`Unknown Purview section: ${id}`)
  return section
}

export function isSectionId(value: unknown): value is PurviewSectionId {
  return typeof value === 'string' && BY_ID.has(value as PurviewSectionId)
}

export const TABS: ReadonlyArray<{ id: PurviewTabId; label: string; description: string }> = [
  { id: 'overview', label: 'Overview', description: 'What each Purview API returned for you, and what it needs.' },
  { id: 'datamap', label: 'Data Map', description: 'Collections, registered sources, scans, and scan configuration.' },
  { id: 'assets', label: 'Assets and lineage', description: 'Asset counts by type and classification, search, and lineage for a chosen asset.' },
  { id: 'glossary', label: 'Glossary and classifications', description: 'Glossary terms, classification definitions, and the Dataverse, Power BI, and Fabric types.' },
  { id: 'catalog', label: 'Unified Catalog', description: 'Governance domains, data products, terms, critical data elements, objectives, policies, and health.' },
  { id: 'governance', label: 'Access and governance', description: 'Collection roles, DevOps policies, workflows, and data shares.' },
]

export function sectionsForTab(tab: PurviewTabId): SectionDefinition[] {
  return SECTIONS.filter((section) => section.tab === tab)
}

/** Why a section shows no data when Purview refuses the caller. Names the role; never echoes upstream text. */
export function noAccessNote(section: SectionDefinition): string {
  return `Purview did not allow this account to read ${section.title.toLowerCase()}. Role needed: ${section.role}. Ask a Purview administrator to assign it; the portal never changes roles.`
}

export function notProvisionedNote(section: SectionDefinition): string {
  return section.scope === 'tenant'
    ? `Purview reports no ${section.title.toLowerCase()} service for this tenant. Unified Catalog may not be set up, or data governance may not be available to your tenant.`
    : `Purview could not find this account or the ${section.title.toLowerCase()} service on it. Check the account name, or pick another account.`
}

export function unavailableNote(section: SectionDefinition, detail?: string): string {
  return `${section.title} could not be loaded right now${detail ? ` (${detail})` : ''}. Try again; if it persists, the preview API may have changed.`
}
