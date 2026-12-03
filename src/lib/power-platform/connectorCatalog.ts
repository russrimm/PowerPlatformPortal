/**
 * Shared model for the Power Platform connector catalog: the shape the API
 * returns, how a raw Power Apps record becomes that shape, and the pure search,
 * filter, sort and facet logic the catalog page runs over the loaded list.
 *
 * Nothing here touches the network or Node APIs, so the server route and the
 * browser page share one definition and tests can run it directly.
 */

/** The fields of a Power Apps `apis` record that the catalog reads. */
export interface RawCatalogConnector {
  id?: string
  name?: string
  type?: string
  properties?: {
    displayName?: string
    iconUri?: string
    iconUrl?: string
    publisher?: string
    tier?: string
    connectorType?: string
    capabilities?: unknown
    createdTime?: string
    changedTime?: string
    description?: string
    releaseTag?: string
    isCustomApi?: boolean
  }
}

export interface CatalogConnector {
  /** Full resource id, for example `/providers/Microsoft.PowerApps/apis/shared_office365`. */
  id: string
  /** Short connector name, for example `shared_office365`. */
  name: string
  displayName: string
  /** Only ever an `https:` URL; anything else is dropped so the page shows initials instead. */
  iconUri?: string
  /** `Unknown publisher` when the catalog reported none. Never guessed. */
  publisher: string
  /** The catalog's own text (`Standard`, `Premium`, or a newer value); `Unknown` when not reported. */
  tier: string
  connectorType?: string
  capabilities: string[]
  description?: string
  releaseTag?: string
  isCustom?: boolean
  createdTime?: string
  changedTime?: string
  /** Advanced connector policy state merged by the API route. Not shown on the catalog page. */
  acpStatus?: string
}

export type CatalogPartialReason = 'page_cap' | 'item_cap' | 'time_cap' | 'page_failed' | 'link_rejected'
export type CatalogSource = 'admin' | 'default-environment'

/** Response of GET /api/power-platform/connectors/catalog on success (complete or partial). */
export interface CatalogPayload {
  value: CatalogConnector[]
  /**
   * Number of unique connectors returned. The upstream API reports no total, so when
   * `complete` is false this is a lower bound, not the size of the catalog.
   */
  total: number
  /** True only when the service reported no further pages. */
  complete: boolean
  partialReason?: CatalogPartialReason
  pagesFetched: number
  source: CatalogSource
  acpError?: string
}

export const UNKNOWN_PUBLISHER = 'Unknown publisher'
export const UNKNOWN_TIER = 'Unknown'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Accepts only absolute `https:` URLs so a record can never put another scheme in an image source. */
export function safeIconUri(value: unknown): string | undefined {
  const candidate = text(value)
  if (!candidate) return undefined
  try {
    const url = new URL(candidate)
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : undefined
  } catch {
    return undefined
  }
}

export function shapeConnector(raw: RawCatalogConnector): CatalogConnector | null {
  const rawId = text(raw.id)
  const rawName = text(raw.name)
  if (!rawId && !rawName) return null
  const properties = raw.properties ?? {}
  const name = rawName ?? rawId!.split('/').filter(Boolean).pop() ?? rawId!
  return {
    id: rawId ?? name,
    name,
    displayName: text(properties.displayName) ?? name,
    iconUri: safeIconUri(properties.iconUri) ?? safeIconUri(properties.iconUrl),
    publisher: text(properties.publisher) ?? UNKNOWN_PUBLISHER,
    tier: text(properties.tier) ?? UNKNOWN_TIER,
    connectorType: text(properties.connectorType),
    capabilities: Array.isArray(properties.capabilities)
      ? properties.capabilities.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : [],
    description: text(properties.description),
    releaseTag: text(properties.releaseTag),
    isCustom: properties.isCustomApi === true ? true : undefined,
    createdTime: text(properties.createdTime),
    changedTime: text(properties.changedTime),
  }
}

/** Shapes raw records and drops duplicates by resource id (case-insensitive), keeping the first. */
export function shapeAndDedupe(raw: readonly RawCatalogConnector[]): { connectors: CatalogConnector[]; duplicates: number } {
  const seen = new Set<string>()
  const connectors: CatalogConnector[] = []
  let duplicates = 0
  for (const record of raw) {
    const shaped = shapeConnector(record)
    if (!shaped) continue
    const key = shaped.id.toLowerCase()
    if (seen.has(key)) {
      duplicates += 1
      continue
    }
    seen.add(key)
    connectors.push(shaped)
  }
  return { connectors, duplicates }
}

/**
 * Microsoft Learn page for a connector, from its short name (`shared_twitter` becomes
 * `/connectors/twitter/`). Custom connectors have no published page, so they get none.
 */
export function connectorLearnUrl(connector: Pick<CatalogConnector, 'name' | 'isCustom'>): string | null {
  if (connector.isCustom) return null
  const slug = connector.name.replace(/^shared_/i, '').toLowerCase()
  // Custom connector names carry a `.` suffix; certified connector names never do.
  if (!slug || slug.includes('.')) return null
  return `https://learn.microsoft.com/en-us/connectors/${encodeURIComponent(slug)}/`
}

export type TierKind = 'standard' | 'premium' | 'other'

export function tierKind(tier: string): TierKind {
  const value = tier.trim().toLowerCase()
  return value === 'premium' ? 'premium' : value === 'standard' ? 'standard' : 'other'
}

/** Text for the tier badge. Newer tier values are shown as reported; a missing tier says so. */
export function tierLabel(tier: string): string {
  const kind = tierKind(tier)
  if (kind === 'premium') return 'Premium'
  if (kind === 'standard') return 'Standard'
  return tier === UNKNOWN_TIER ? 'Tier not reported' : tier
}

/** Up to two letters for the placeholder tile shown when a connector has no usable icon. */
export function connectorInitials(displayName: string): string {
  const [first, second] = displayName.match(/[\p{L}\p{N}]+/gu) ?? []
  if (!first) return '?'
  const leading = (word: string) => Array.from(word)[0] ?? ''
  const letters = second ? `${leading(first)}${leading(second)}` : Array.from(first).slice(0, 2).join('')
  return letters.toUpperCase()
}

// ---------------------------------------------------------------------------
// Search, filter, sort
// ---------------------------------------------------------------------------

export type TierFilter = 'all' | 'standard' | 'premium'
export type CatalogSortKey = 'relevance' | 'displayName' | 'publisher' | 'tier'
export interface CatalogSort {
  key: CatalogSortKey
  direction: 'asc' | 'desc'
}

export interface CatalogQuery {
  search: string
  tier: TierFilter
  /** Exact publisher text, or empty for every publisher. */
  publisher: string
  /** Exact capability text, or empty for any. */
  capability: string
  sort: CatalogSort
}

export const DEFAULT_QUERY: CatalogQuery = {
  search: '',
  tier: 'all',
  publisher: '',
  capability: '',
  sort: { key: 'relevance', direction: 'asc' },
}

export function isQueryFiltered(query: CatalogQuery): boolean {
  return Boolean(query.search.trim()) || query.tier !== 'all' || Boolean(query.publisher) || Boolean(query.capability)
}

export interface IndexedConnector {
  connector: CatalogConnector
  name: string
  displayName: string
  publisher: string
  description: string
}

/** Lowercases the searchable fields once so each keystroke only does substring checks. */
export function buildCatalogIndex(connectors: readonly CatalogConnector[]): IndexedConnector[] {
  return connectors.map(connector => ({
    connector,
    name: connector.name.toLowerCase(),
    displayName: connector.displayName.toLowerCase(),
    publisher: connector.publisher.toLowerCase(),
    description: (connector.description ?? '').toLowerCase(),
  }))
}

function terms(search: string): string[] {
  return search.toLowerCase().split(/\s+/).filter(Boolean)
}

function matchesTerms(entry: IndexedConnector, searchTerms: readonly string[]): boolean {
  return searchTerms.every(term =>
    entry.displayName.includes(term) || entry.publisher.includes(term) ||
    entry.description.includes(term) || entry.name.includes(term))
}

function wordStart(value: string, term: string): boolean {
  return value.startsWith(term) || value.includes(` ${term}`)
}

/** Higher is a better match. Name matches outrank publisher matches, which outrank description matches. */
export function relevanceScore(entry: IndexedConnector, searchTerms: readonly string[]): number {
  let score = 0
  for (const term of searchTerms) {
    if (entry.displayName.startsWith(term)) score += 100
    else if (wordStart(entry.displayName, term)) score += 60
    else if (entry.displayName.includes(term)) score += 40
    if (entry.name.includes(term)) score += 30
    if (entry.publisher.includes(term)) score += 20
    if (entry.description.includes(term)) score += 5
  }
  return score
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
// Unknown and newer tier values always sort last, so neither direction buries Premium or Standard under them.
const TIER_ORDER: Record<'asc' | 'desc', Record<TierKind, number>> = {
  asc: { premium: 0, standard: 1, other: 2 },
  desc: { standard: 0, premium: 1, other: 2 },
}

function compareByName(a: CatalogConnector, b: CatalogConnector): number {
  return collator.compare(a.displayName, b.displayName) || collator.compare(a.name, b.name)
}

export function sortConnectors(
  entries: readonly IndexedConnector[],
  sort: CatalogSort,
  search: string,
): CatalogConnector[] {
  const sign = sort.direction === 'asc' ? 1 : -1
  const searchTerms = terms(search)
  const sorted = [...entries]
  if (sort.key === 'relevance') {
    const scores = new Map(sorted.map(entry => [entry, relevanceScore(entry, searchTerms)]))
    sorted.sort((a, b) => (scores.get(b)! - scores.get(a)!) || compareByName(a.connector, b.connector))
  } else if (sort.key === 'displayName') {
    sorted.sort((a, b) => sign * compareByName(a.connector, b.connector))
  } else if (sort.key === 'publisher') {
    sorted.sort((a, b) =>
      sign * collator.compare(a.connector.publisher, b.connector.publisher) || compareByName(a.connector, b.connector))
  } else {
    const order = TIER_ORDER[sort.direction]
    sorted.sort((a, b) =>
      (order[tierKind(a.connector.tier)] - order[tierKind(b.connector.tier)]) ||
      compareByName(a.connector, b.connector))
  }
  return sorted.map(entry => entry.connector)
}

/** Applies the query to a prebuilt index and returns the matching connectors in sort order. */
export function queryCatalog(index: readonly IndexedConnector[], query: CatalogQuery): CatalogConnector[] {
  const searchTerms = terms(query.search)
  const matches = index.filter(entry => {
    const { connector } = entry
    if (query.tier !== 'all' && tierKind(connector.tier) !== query.tier) return false
    if (query.publisher && connector.publisher !== query.publisher) return false
    if (query.capability && !connector.capabilities.includes(query.capability)) return false
    return matchesTerms(entry, searchTerms)
  })
  return sortConnectors(matches, query.sort, query.search)
}

export interface Facet {
  value: string
  count: number
}

function facetsOf(values: Iterable<string>): Facet[] {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || collator.compare(a.value, b.value))
}

/** Publishers present in the catalog, most connectors first. */
export function publisherFacets(connectors: readonly CatalogConnector[]): Facet[] {
  return facetsOf(connectors.map(connector => connector.publisher))
}

/** Capability values the catalog actually reported. Empty when it reported none, so no control is shown. */
export function capabilityFacets(connectors: readonly CatalogConnector[]): Facet[] {
  return facetsOf(connectors.flatMap(connector => connector.capabilities))
}

export function tierCounts(connectors: readonly CatalogConnector[]): Record<TierKind, number> {
  const counts: Record<TierKind, number> = { standard: 0, premium: 0, other: 0 }
  for (const connector of connectors) counts[tierKind(connector.tier)] += 1
  return counts
}

/** Descriptions longer than this get a "Read full description" toggle on the card. */
export const DESCRIPTION_CLAMP_CHARS = 140

export const PARTIAL_REASON_TEXT: Record<CatalogPartialReason, (shown: string) => string> = {
  page_cap: shown => `Only the first ${shown} connectors were retrieved before the request reached its page limit.`,
  item_cap: shown => `Only the first ${shown} connectors were retrieved before the request reached its connector limit.`,
  time_cap: shown => `Only the first ${shown} connectors were retrieved before the request ran out of time.`,
  page_failed: shown => `Microsoft stopped answering partway through the catalog, so only the first ${shown} connectors were retrieved.`,
  link_rejected: shown => `The catalog sent a next-page link the portal does not follow, so only the first ${shown} connectors were retrieved.`,
}
