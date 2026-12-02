import 'server-only'

import { mapWithConcurrency } from '@/lib/power-platform/drift/collectors/shared'

import { purviewRequest, type UpstreamResult } from './client.server'
import { noteForFailure, statusForFailure, worstStatus, type UpstreamFailure } from './failure'
import * as parse from './parsers'
import type { SectionDefinition } from './registry'
import type { SectionColumn, SectionPayload, SectionRow, SectionStatus } from './types'
import { POWER_PLATFORM_SOURCE_KINDS, skipTokenFromLink } from './validation'

/**
 * One loader per section. Each makes a bounded number of read-only calls,
 * caps what it returns, and reports a failed call as a status with a plain
 * note instead of throwing, so one refused API never blanks the page.
 */

export const MAX_ROWS = 500
export const PAGE_SIZE = 50
export const MAX_PAGES = 4
const FANOUT = 4
const MAX_DATA_SOURCES = 25
const MAX_GLOSSARIES = 5

export interface LoaderContext {
  token: string
  def: SectionDefinition
  /** Host for this section: the selected account, or the tenant endpoint for tenant-scoped sections. */
  host: string
  /** Governance domain names by id, for Unified Catalog sections that reference a domain. */
  domainNames: Map<string, string>
}

type Params = Record<string, string | number | undefined>

function url(path: string, params: Params): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value))
  return `${path}?${query.toString()}`
}

function get<T = unknown>(ctx: LoaderContext, path: string, params: Params, label: string): Promise<UpstreamResult<T>> {
  return purviewRequest<T>(ctx.token, ctx.host, url(path, params), { label: `${ctx.def.id}:${label}` })
}

function empty(def: SectionDefinition): string {
  return `${def.title} returned nothing. Items your role cannot see are not counted.`
}

function finish(
  def: SectionDefinition,
  columns: SectionColumn[],
  rows: SectionRow[],
  options: { status?: SectionStatus; total?: number | null; truncated?: boolean; note?: string | null; summary?: SectionPayload['summary'] } = {},
): SectionPayload {
  const capped = rows.slice(0, MAX_ROWS)
  const status = options.status ?? (capped.length ? 'available' : 'empty')
  return {
    section: def.id,
    status,
    generatedAt: new Date().toISOString(),
    columns,
    rows: capped,
    total: options.total ?? null,
    truncated: Boolean(options.truncated) || rows.length > MAX_ROWS,
    note: status === 'empty' ? [empty(def), options.note].filter(Boolean).join(' ') : (options.note ?? null),
    errorCode: null,
    httpStatus: null,
    summary: options.summary ?? [],
  }
}

export function failedSection(def: SectionDefinition, failure: UpstreamFailure): SectionPayload {
  return {
    section: def.id,
    status: statusForFailure(failure),
    generatedAt: new Date().toISOString(),
    columns: [],
    rows: [],
    total: null,
    truncated: false,
    note: noteForFailure(def, failure),
    errorCode: failure.errorCode,
    httpStatus: failure.httpStatus,
    summary: [],
  }
}

const count = (label: string, value: number): { label: string; value: string } => ({ label, value: value.toLocaleString('en-US') })

type Paged = { ok: true; items: unknown[]; truncated: boolean; note: string | null } | { ok: false; failure: UpstreamFailure }

/** `skip`/`top` paging used by the Unified Catalog list APIs. */
async function pageSkipTop(ctx: LoaderContext, path: string, extra: Params, field = 'value'): Promise<Paged> {
  const items: unknown[] = []
  let truncated = false
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await get(ctx, path, { 'api-version': ctx.def.apiVersion, skip: page * PAGE_SIZE, top: PAGE_SIZE, ...extra }, `page${page}`)
    if (!result.ok) {
      return page === 0
        ? { ok: false, failure: result }
        : { ok: true, items, truncated: true, note: 'Later pages could not be loaded, so the list is partial.' }
    }
    const batch = parse.list(parse.rec(result.data)?.[field])
    items.push(...batch)
    if (batch.length < PAGE_SIZE) return { ok: true, items, truncated, note: null }
    truncated = page === MAX_PAGES - 1
  }
  return { ok: true, items, truncated, note: null }
}

/** `$skipToken` paging used by collections and governance domains; the upstream `nextLink` is never followed. */
async function pageSkipToken(ctx: LoaderContext, path: string, field: string): Promise<Paged> {
  const items: unknown[] = []
  let token: string | null = null
  for (let page = 0; page < MAX_PAGES + 1; page += 1) {
    const result: UpstreamResult<unknown> = await get(ctx, path, { 'api-version': ctx.def.apiVersion, $skipToken: token ?? undefined }, `page${page}`)
    if (!result.ok) {
      return page === 0
        ? { ok: false, failure: result }
        : { ok: true, items, truncated: true, note: 'Later pages could not be loaded, so the list is partial.' }
    }
    const body = parse.rec(result.data)
    items.push(...parse.list(body?.[field]))
    const next = skipTokenFromLink(body?.nextLink)
    if (!next || items.length >= MAX_ROWS) return { ok: true, items, truncated: Boolean(next), note: null }
    token = next
  }
  return { ok: true, items, truncated: true, note: null }
}

// ── Account and scanning ────────────────────────────────────────────────────

async function loadCollections(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await pageSkipToken(ctx, '/account/collections', 'value')
  if (!result.ok) return failedSection(ctx.def, result.failure)
  return finish(ctx.def, parse.COLLECTION_COLUMNS, parse.collectionRows(result.items), {
    truncated: result.truncated,
    note: result.note,
    summary: [count('Collections', result.items.length)],
  })
}

async function loadDataSources(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await get(ctx, '/scan/datasources', { 'api-version': ctx.def.apiVersion }, 'list')
  if (!result.ok) return failedSection(ctx.def, result)
  const sources = parse.parseDataSources(result.data)
  const related = sources.filter((source) => source.kind && POWER_PLATFORM_SOURCE_KINDS[source.kind]).length
  return finish(ctx.def, parse.DATA_SOURCE_COLUMNS, parse.dataSourceRows(sources), {
    summary: [count('Data sources', sources.length), count('Dataverse, Power BI, or Fabric sources', related)],
  })
}

async function loadScans(ctx: LoaderContext): Promise<SectionPayload> {
  const list = await get(ctx, '/scan/datasources', { 'api-version': ctx.def.apiVersion }, 'datasources')
  if (!list.ok) return failedSection(ctx.def, list)
  const sources = parse.parseDataSources(list.data)
  const scanned = sources.slice(0, MAX_DATA_SOURCES)

  const results = await mapWithConcurrency(scanned, FANOUT, async (source) => ({
    source,
    result: await get(ctx, `/scan/datasources/${encodeURIComponent(source.name)}/scans`, { 'api-version': ctx.def.apiVersion }, 'scans'),
  }))
  const failures = results.flatMap((entry) => (entry.result.ok ? [] : [entry.result]))
  const rows = results.flatMap((entry) => (entry.result.ok ? parse.scanRows(entry.source.name, entry.result.data) : []))

  if (failures.length && !rows.length) {
    const worst = worstStatus(failures.map(statusForFailure))
    return failedSection(ctx.def, failures.find((failure) => statusForFailure(failure) === worst) ?? failures[0])
  }
  const notes: string[] = []
  if (sources.length > scanned.length) notes.push(`Scans are listed for the first ${scanned.length} of ${sources.length} data sources.`)
  if (failures.length) notes.push(`Scans could not be read for ${failures.length} of ${scanned.length} data sources.`)
  return finish(ctx.def, parse.SCAN_COLUMNS, rows, {
    truncated: sources.length > scanned.length,
    note: notes.join(' ') || null,
    summary: [count('Scans', rows.length), count('Data sources checked', scanned.length)],
  })
}

async function loadScanning(ctx: LoaderContext): Promise<SectionPayload> {
  const calls = [
    ['ruleset', '/scan/scanrulesets'],
    ['classificationRule', '/scan/classificationrules'],
    ['integrationRuntime', '/scan/integrationruntimes'],
    ['keyVault', '/scan/azureKeyVaults'],
    ['credential', '/scan/credentials'],
  ] as const
  const results = await Promise.all(calls.map(async ([kind, path]) => ({ kind, result: await get(ctx, path, { 'api-version': ctx.def.apiVersion }, kind) })))

  const rows: SectionRow[] = []
  const failed: Array<{ kind: string; failure: UpstreamFailure }> = []
  let systemRules = 0
  for (const { kind, result } of results) {
    if (!result.ok) {
      failed.push({ kind, failure: result })
      continue
    }
    const parsed = parse.scanningRows(kind, result.data)
    rows.push(...parsed.rows)
    systemRules += parsed.systemCount
  }
  if (failed.length === calls.length) return failedSection(ctx.def, failed[0].failure)

  const labels: Record<string, string> = {
    ruleset: 'scan rulesets', classificationRule: 'classification rules', integrationRuntime: 'integration runtimes',
    keyVault: 'key vault connections', credential: 'credentials',
  }
  const note = failed.length
    ? `Not readable: ${failed.map((entry) => `${labels[entry.kind]} (${statusForFailure(entry.failure) === 'no_access' ? 'no access' : 'unavailable'})`).join(', ')}.`
    : null
  return finish(ctx.def, parse.SCANNING_COLUMNS, rows, {
    note,
    summary: [count('Items', rows.length), count('Built-in classification rules (not listed)', systemRules)],
  })
}

// ── Data Map ────────────────────────────────────────────────────────────────

async function loadAssets(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await purviewRequest(
    ctx.token,
    ctx.host,
    url('/datamap/api/search/query', { 'api-version': ctx.def.apiVersion }),
    {
      label: 'assets:facets',
      method: 'POST',
      body: { keywords: '*', limit: 1, facets: parse.ASSET_FACETS.map(([facet]) => ({ facet, count: 100 })) },
    },
  )
  if (!result.ok) return failedSection(ctx.def, result)
  const { total, approximate } = parse.searchTotal(result.data)
  const rows = parse.assetFacetRows(result.data)
  return finish(ctx.def, parse.ASSET_FACET_COLUMNS, rows, {
    total,
    note: rows.length
      ? 'Each group lists up to 100 values. An asset can appear under several classifications, labels, or terms.'
      : total === 0 ? 'The Data Map holds no assets you can see. Scan a source, or ask for Data Reader on the collections that hold assets.' : null,
    status: rows.length ? 'available' : 'empty',
    summary: total === null ? [] : [{ label: 'Assets visible to you', value: `${total.toLocaleString('en-US')}${approximate ? ' (approximate)' : ''}` }],
  })
}

async function loadTypedefs(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await get(ctx, '/datamap/api/atlas/v2/types/typedefs/headers', { 'api-version': ctx.def.apiVersion }, 'headers')
  if (!result.ok) return failedSection(ctx.def, result)
  const parsed = parse.typedefRows(result.data)
  return finish(ctx.def, parse.TYPEDEF_COLUMNS, parsed.rows, {
    note: 'Custom classifications are those whose name does not start with MICROSOFT. Dataverse, Power BI, and Fabric entity types are matched by name prefix.',
    summary: [count('Type definitions', parsed.total), count('Custom classifications', parsed.custom), count('Dataverse, Power BI, and Fabric entity types', parsed.powerPlatform)],
  })
}

async function loadGlossary(ctx: LoaderContext): Promise<SectionPayload> {
  const listed = await get(ctx, '/datamap/api/atlas/v2/glossary', { 'api-version': ctx.def.apiVersion, limit: 50, offset: 0, ignoreTermsAndCategories: 'true' }, 'glossaries')
  if (!listed.ok) return failedSection(ctx.def, listed)
  const glossaries = parse.parseGlossaries(listed.data)
  const used = glossaries.slice(0, MAX_GLOSSARIES)

  const results = await mapWithConcurrency(used, FANOUT, async (glossary) => {
    const terms: SectionRow[] = []
    let truncated = false
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await get(ctx, `/datamap/api/atlas/v2/glossary/${glossary.guid}/terms`, { 'api-version': ctx.def.apiVersion, limit: 100, offset: page * 100 }, 'terms')
      if (!result.ok) return { terms, failure: result, truncated: true }
      const batch = parse.glossaryTermRows(glossary.name, result.data)
      terms.push(...batch)
      if (parse.list(result.data).length < 100) return { terms, failure: null, truncated }
      truncated = page === MAX_PAGES - 1
    }
    return { terms, failure: null, truncated }
  })

  const rows = results.flatMap((entry) => entry.terms)
  const failures = results.flatMap((entry) => (entry.failure ? [entry.failure] : []))
  const notes: string[] = []
  if (glossaries.length > used.length) notes.push(`Terms are listed for the first ${used.length} of ${glossaries.length} glossaries.`)
  if (failures.length) notes.push(`Terms could not be read for ${failures.length} glossary${failures.length === 1 ? '' : 'ies'}.`)
  return finish(ctx.def, parse.GLOSSARY_COLUMNS, rows, {
    truncated: glossaries.length > used.length || results.some((entry) => entry.truncated),
    note: notes.join(' ') || (glossaries.length && !rows.length ? 'Glossaries exist but hold no terms you can see.' : null),
    summary: [count('Glossaries', glossaries.length), count('Terms listed', rows.length)],
  })
}

// ── Policy, workflow, share ─────────────────────────────────────────────────

async function loadPolicies(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await get(ctx, '/policyStore/metadataPolicies', { 'api-version': ctx.def.apiVersion }, 'list')
  if (!result.ok) return failedSection(ctx.def, result)
  const rows = parse.policyRows(result.data)
  return finish(ctx.def, parse.POLICY_COLUMNS, rows, {
    note: 'Counts only; principal identities are not shown. Role assignments inherit down the collection tree.',
    summary: [count('Role assignments listed', rows.length)],
  })
}

async function loadDevops(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await get(ctx, '/policyStore/devops-policies', { 'api-version': ctx.def.apiVersion }, 'list')
  if (!result.ok) return failedSection(ctx.def, result)
  const rows = parse.devopsRows(result.data)
  return finish(ctx.def, parse.DEVOPS_COLUMNS, rows, { summary: [count('Policies', rows.length)] })
}

async function loadWorkflows(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await get(ctx, '/workflow/workflows', { 'api-version': ctx.def.apiVersion }, 'list')
  if (!result.ok) return failedSection(ctx.def, result)
  const rows = parse.workflowRows(result.data)
  return finish(ctx.def, parse.WORKFLOW_COLUMNS, rows, {
    note: 'Workflow runs, tasks, and approvals are per-person queues and are not listed here.',
    summary: [count('Workflows', rows.length)],
  })
}

async function loadShares(ctx: LoaderContext): Promise<SectionPayload> {
  const [sent, received] = await Promise.all([
    get(ctx, '/share/sentShares', { 'api-version': ctx.def.apiVersion }, 'sent'),
    get(ctx, '/share/receivedShares/detached', { 'api-version': ctx.def.apiVersion }, 'received'),
  ])
  if (!sent.ok && !received.ok) return failedSection(ctx.def, sent)
  const rows = [
    ...(sent.ok ? parse.shareRows('Sent', sent.data) : []),
    ...(received.ok ? parse.shareRows('Received', received.data) : []),
  ]
  const missing = [!sent.ok ? 'sent shares' : null, !received.ok ? 'received shares' : null].filter(Boolean)
  return finish(ctx.def, parse.SHARE_COLUMNS, rows, {
    note: [
      missing.length ? `Not readable: ${missing.join(' and ')}.` : null,
      'Received shares that are attached to a storage account are not listed; they are tracked per collection.',
    ].filter(Boolean).join(' '),
    summary: [count('Shares', rows.length)],
  })
}

// ── Unified Catalog ─────────────────────────────────────────────────────────

const CATALOG = '/datagovernance/catalog'

async function loadDomains(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await pageSkipToken(ctx, `${CATALOG}/businessdomains`, 'value')
  if (!result.ok) return failedSection(ctx.def, result.failure)
  const domains = parse.parseDomains(result.items)
  return finish(ctx.def, parse.DOMAIN_COLUMNS, parse.domainRows(domains), {
    truncated: result.truncated,
    note: result.note,
    summary: [count('Governance domains', domains.length)],
  })
}

async function loadCatalogList(
  ctx: LoaderContext,
  path: string,
  columns: SectionColumn[],
  toRows: (items: unknown[], domains: Map<string, string>) => SectionRow[],
  noun: string,
  extra: Params = {},
): Promise<SectionPayload> {
  const result = await pageSkipTop(ctx, path, extra)
  if (!result.ok) return failedSection(ctx.def, result.failure)
  const rows = toRows(result.items, ctx.domainNames)
  return finish(ctx.def, columns, rows, {
    truncated: result.truncated,
    note: result.note ?? (result.truncated ? `Showing the first ${rows.length} ${noun}.` : null),
    summary: [count(noun.charAt(0).toUpperCase() + noun.slice(1), rows.length)],
  })
}

async function loadCatalogPolicies(ctx: LoaderContext): Promise<SectionPayload> {
  const result = await get(ctx, `${CATALOG}/policies`, { 'api-version': ctx.def.apiVersion }, 'list')
  if (!result.ok) return failedSection(ctx.def, result)
  const rows = parse.catalogPolicyRows(result.data)
  return finish(ctx.def, parse.CATALOG_POLICY_COLUMNS, rows, { summary: [count('Policy sets', rows.length)] })
}

async function loadHealth(ctx: LoaderContext): Promise<SectionPayload> {
  const [controls, assessments] = await Promise.all([
    get(ctx, '/datagovernance/health/controls', { 'api-version': ctx.def.apiVersion }, 'controls'),
    get(ctx, '/datagovernance/health/controls/assessments', { 'api-version': ctx.def.apiVersion }, 'assessments'),
  ])
  if (!controls.ok && !assessments.ok) return failedSection(ctx.def, controls)
  const rows = [
    ...(controls.ok ? parse.healthControlRows(controls.data) : []),
    ...(assessments.ok ? parse.healthAssessmentRows(assessments.data) : []),
  ]
  const missing = [!controls.ok ? 'controls' : null, !assessments.ok ? 'assessments' : null].filter(Boolean)
  return finish(ctx.def, parse.HEALTH_COLUMNS, rows, {
    note: missing.length ? `Not readable: ${missing.join(' and ')}.` : null,
    summary: [count('Controls and assessments', rows.length)],
  })
}

const LOADERS: Record<SectionDefinition['id'], (ctx: LoaderContext) => Promise<SectionPayload>> = {
  collections: loadCollections,
  datasources: loadDataSources,
  scans: loadScans,
  scanning: loadScanning,
  assets: loadAssets,
  typedefs: loadTypedefs,
  glossary: loadGlossary,
  policies: loadPolicies,
  devops: loadDevops,
  workflows: loadWorkflows,
  shares: loadShares,
  domains: loadDomains,
  dataProducts: (ctx) => loadCatalogList(ctx, `${CATALOG}/dataProducts`, parse.DATA_PRODUCT_COLUMNS, parse.dataProductRows, 'data products'),
  terms: (ctx) => loadCatalogList(ctx, `${CATALOG}/terms`, parse.TERM_COLUMNS, parse.termRows, 'terms'),
  cdes: (ctx) => loadCatalogList(ctx, `${CATALOG}/criticalDataElements`, parse.CDE_COLUMNS, parse.cdeRows, 'critical data elements'),
  okrs: (ctx) => loadCatalogList(ctx, `${CATALOG}/objectives`, parse.OKR_COLUMNS, parse.okrRows, 'objectives'),
  catalogPolicies: loadCatalogPolicies,
  dataAssets: (ctx) => loadCatalogList(ctx, `${CATALOG}/dataAssets`, parse.DATA_ASSET_COLUMNS, (items) => parse.dataAssetRows(items), 'data assets', { includeExtendedProperties: 'false' }),
  health: loadHealth,
}

/** Runs one section loader. Network and HTTP failures become a status; only consent and session gaps throw (from the token step, upstream of this). */
export async function runSection(ctx: LoaderContext): Promise<SectionPayload> {
  return LOADERS[ctx.def.id](ctx)
}
