import 'server-only'

import { purviewRequest } from './client.server'
import { noteForFailure, statusForFailure, type UpstreamFailure } from './failure'
import { parseLineage, searchResultRows, searchTotal } from './parsers'
import { getSection } from './registry'
import {
  LINEAGE_LIMITS,
  SEARCH_LIMITS,
  type LineageDirection,
  type LineagePayload,
  type SearchFilters,
  type SearchPayload,
} from './types'

/**
 * The two interactive reads: Data Map search (a documented read-only POST) and
 * lineage for one chosen asset. Both take validated input only; the request
 * body is assembled here from fixed field names, never forwarded from the browser.
 */

const DATAMAP_VERSION = '2023-09-01'

export interface SearchInput {
  host: string
  keywords: string
  filters: SearchFilters
  limit: number
  offset: number
}

const FILTER_KEYS = ['entityType', 'assetType', 'classification', 'label', 'term', 'collectionId'] as const

export function buildSearchBody(input: Pick<SearchInput, 'keywords' | 'filters' | 'limit' | 'offset'>): Record<string, unknown> {
  const clauses = FILTER_KEYS.flatMap((key) => {
    const value = input.filters[key]
    return value ? [{ [key]: value }] : []
  })
  return {
    keywords: input.keywords.trim() || '*',
    limit: Math.min(Math.max(1, input.limit), SEARCH_LIMITS.maxLimit),
    offset: Math.min(Math.max(0, input.offset), SEARCH_LIMITS.maxOffset),
    ...(clauses.length === 1 ? { filter: clauses[0] } : clauses.length > 1 ? { filter: { and: clauses } } : {}),
  }
}

function failureFields(failure: UpstreamFailure, title: string): { status: SearchPayload['status']; note: string; errorCode: string | null; httpStatus: number | null } {
  const section = getSection('assets')
  return {
    status: statusForFailure(failure),
    note: noteForFailure({ ...section, title }, failure),
    errorCode: failure.errorCode,
    httpStatus: failure.httpStatus,
  }
}

export async function runSearch(token: string, input: SearchInput): Promise<SearchPayload> {
  const body = buildSearchBody(input)
  const result = await purviewRequest(token, input.host, `/datamap/api/search/query?api-version=${DATAMAP_VERSION}`, {
    label: 'search:query',
    method: 'POST',
    body,
  })
  const generatedAt = new Date().toISOString()
  const offset = body.offset as number
  if (!result.ok) {
    return { ...failureFields(result, 'asset search'), generatedAt, rows: [], total: null, approximate: false, hasMore: false, offset }
  }
  const rows = searchResultRows(result.data)
  const { total, approximate } = searchTotal(result.data)
  const hasMore = total !== null ? offset + rows.length < total : rows.length >= (body.limit as number)
  return {
    status: rows.length ? 'available' : 'empty',
    generatedAt,
    rows,
    total,
    approximate,
    hasMore: hasMore && offset + rows.length < SEARCH_LIMITS.maxOffset,
    offset,
    note: rows.length ? null : 'No assets matched. Assets your role cannot see are never returned.',
    errorCode: null,
    httpStatus: null,
  }
}

export async function runLineage(
  token: string,
  host: string,
  guid: string,
  direction: LineageDirection,
  depth: number,
): Promise<LineagePayload> {
  const query = new URLSearchParams({
    'api-version': DATAMAP_VERSION,
    direction,
    depth: String(Math.min(Math.max(1, depth), LINEAGE_LIMITS.maxDepth)),
    width: String(LINEAGE_LIMITS.width),
  })
  const result = await purviewRequest(token, host, `/datamap/api/atlas/v2/lineage/${guid}?${query.toString()}`, { label: 'lineage:get' })
  const base = { generatedAt: new Date().toISOString(), baseGuid: guid, direction }
  if (!result.ok && result.kind === 'http' && result.httpStatus === 404) {
    // Purview answers an unknown or invisible asset with 404; the account itself is fine.
    return {
      ...base, status: 'empty', nodes: [], edges: [], truncated: false,
      note: 'Purview does not know this asset. It may have been deleted, or your role may not let you see it.',
      errorCode: result.errorCode, httpStatus: 404,
    }
  }
  if (!result.ok) {
    return { ...failureFields(result, 'lineage'), ...base, nodes: [], edges: [], truncated: false }
  }
  const { nodes, edges, truncated } = parseLineage(result.data, guid)
  return {
    ...base,
    status: nodes.length > 1 || edges.length ? 'available' : 'empty',
    nodes,
    edges,
    truncated,
    note: edges.length ? null : 'Purview holds no lineage for this asset in that direction. Lineage appears only for sources and tools that report it.',
    errorCode: null,
    httpStatus: null,
  }
}
