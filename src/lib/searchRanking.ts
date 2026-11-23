/**
 * Relevance ranking for the global admin search (`/api/search/global`).
 *
 * Implements the relevance model from SPEC-PORTAL360 §10:
 *   1. exact identifier match
 *   2. exact display name match
 *   3. prefix match
 *   4. relationship relevance to recently viewed items
 *   5. role-based result boosting
 *
 * Tier 4 is not implemented: the portal has no recently-viewed store yet, and
 * inventing one here would produce a ranking signal that is always empty.
 *
 * Every function in this module is pure so it can be unit-tested without a
 * session, a Graph client, or a database.
 */

export type SearchItemType =
  | 'page'
  | 'command'
  | 'user'
  | 'group'
  | 'device'
  | 'alert'
  | 'role'
  | 'foundry'
  | 'license'
  | 'mailbox'
  | 'environment'

export interface RankableSearchItem {
  id: string
  type: SearchItemType
  title: string
  subtitle?: string
  href: string
  actionLabel?: string
  actionHref?: string
  /**
   * Values a user could plausibly paste to find this exact record: object id,
   * UPN, mail address, SKU part number, serial, resource id. Matched with
   * higher precedence than the display name.
   */
  identifiers?: string[]
}

export interface RankingContext {
  /**
   * Whether the signed-in user holds `portal.write`. Viewers cannot execute
   * write workflows, so action-oriented commands are demoted for them.
   */
  canWrite: boolean
}

/**
 * Match tiers, in the precedence order defined by the spec. The gaps between
 * tiers are wide enough that no combination of the small adjustments below can
 * promote a lower tier above a higher one.
 */
const TIER = {
  exactIdentifier: 10_000,
  exactTitle: 8_000,
  prefixTitle: 6_000,
  prefixIdentifier: 4_500,
  substringTitle: 3_000,
  substringOther: 1_500,
  none: 0,
} as const

/**
 * Tie-breaker only. Applied when two items match the query equally well, to
 * prefer the concrete tenant object over a navigational shortcut to it —
 * searching a person's name should surface the person above the Users page.
 */
const TYPE_WEIGHT: Record<SearchItemType, number> = {
  user: 90,
  device: 85,
  group: 80,
  mailbox: 75,
  alert: 70,
  environment: 65,
  foundry: 60,
  license: 55,
  role: 50,
  command: 30,
  page: 20,
}

/** Demotion applied to action-oriented commands for users without write access. */
const READ_ONLY_COMMAND_PENALTY = 25

function normalizeForMatch(value: string): string {
  return value.trim().toLowerCase()
}

/**
 * Rewards items whose title is mostly the query over items that merely contain
 * it, so "Sales" ranks the "Sales" group above "Sales Engineering Archive".
 * Bounded to 0..40 so it can only ever break ties inside a tier.
 */
function concisenessBonus(title: string, query: string): number {
  if (!title) return 0
  const ratio = Math.min(query.length / title.length, 1)
  return Math.round(ratio * 40)
}

export function scoreSearchItem(
  item: RankableSearchItem,
  query: string,
  context: RankingContext,
): number {
  const q = normalizeForMatch(query)
  if (!q) return TIER.none

  const title = normalizeForMatch(item.title || '')
  const subtitle = normalizeForMatch(item.subtitle || '')
  const identifiers = (item.identifiers || [])
    .map(normalizeForMatch)
    .filter(Boolean)

  let tier: number = TIER.none

  if (identifiers.some((identifier) => identifier === q)) {
    tier = TIER.exactIdentifier
  } else if (title === q) {
    tier = TIER.exactTitle
  } else if (title.startsWith(q)) {
    tier = TIER.prefixTitle
  } else if (identifiers.some((identifier) => identifier.startsWith(q))) {
    tier = TIER.prefixIdentifier
  } else if (title.includes(q)) {
    tier = TIER.substringTitle
  } else if (
    subtitle.includes(q) ||
    identifiers.some((identifier) => identifier.includes(q))
  ) {
    tier = TIER.substringOther
  } else {
    // Upstream providers (Graph `startswith` filters, Resource Graph) already
    // applied their own matching, so a result with no local textual match is
    // still a legitimate hit — just the weakest one.
    tier = TIER.none
  }

  let score = tier + TYPE_WEIGHT[item.type] + concisenessBonus(title, q)

  if (!context.canWrite && item.type === 'command') {
    score -= READ_ONLY_COMMAND_PENALTY
  }

  return score
}

/**
 * Ranks results and returns them **clustered by type**, with groups ordered by
 * their best-scoring member and items ordered by score within each group.
 *
 * Clustering is deliberate. The command palette renders results grouped by type
 * but drives keyboard navigation from the flat array, so a globally interleaved
 * sort would make the arrow keys jump around the screen. Emitting group-major
 * order keeps the flat order identical to the rendered order.
 */
export function rankSearchItems<T extends RankableSearchItem>(
  items: T[],
  query: string,
  context: RankingContext,
  limit: number,
): T[] {
  const scored = items.map((item, index) => ({
    item,
    index,
    score: scoreSearchItem(item, query, context),
  }))

  const groups = new Map<SearchItemType, typeof scored>()
  for (const entry of scored) {
    const existing = groups.get(entry.item.type)
    if (existing) {
      existing.push(entry)
    } else {
      groups.set(entry.item.type, [entry])
    }
  }

  const orderedGroups = Array.from(groups.values())
    .map((group) => {
      // `index` keeps the sort stable for items that score identically.
      group.sort((a, b) => b.score - a.score || a.index - b.index)
      return group
    })
    .sort((a, b) => b[0].score - a[0].score || a[0].index - b[0].index)

  return orderedGroups.flat().slice(0, limit).map((entry) => entry.item)
}
