import 'server-only'

import { fetchODataJson, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import {
  AnalyticsAccumulator,
  type RawTranscript,
} from '@/lib/power-platform/agentAnalytics'
import type { AgentAnalytics, SessionMeta, TranscriptSampling, TranscriptStopReason } from '@/types/agentAnalytics'

/** Most conversations rows one request reads. Reaching it is disclosed, never silent. */
export const TRANSCRIPT_ROW_CAP = 1500
/** Rows per page. Each row can hold up to 1 MB of `content`, so pages stay small. */
export const TRANSCRIPT_PAGE_SIZE = 100
const MAX_PAGES = 40
const PAGE_TIMEOUT_MS = 30_000
/** Wall-clock budget for the whole read, so a slow environment cannot hold the request open. */
export const TRANSCRIPT_TIME_BUDGET_MS = 60_000

const SELECT = [
  'conversationtranscriptid',
  'name',
  'conversationstarttime',
  'createdon',
  'modifiedon',
  'schematype',
  'schemaversion',
  'metadata',
  'content',
].join(',')

/**
 * A failed Dataverse read. Only the HTTP status is kept: the upstream body can echo
 * query text, record details, and principal names, and must never reach a client or a log.
 */
export class TranscriptReadError extends Error {
  constructor(readonly status: number) {
    super(`Dataverse conversationtranscript read failed (${status})`)
    this.name = 'TranscriptReadError'
  }
}

export type { TranscriptSampling, TranscriptStopReason }

export interface TranscriptWindow {
  /** Inclusive lower bound on `conversationstarttime`, ISO 8601 UTC. */
  startIso: string
  /** Inclusive upper bound, ISO 8601 UTC. */
  endIso?: string
}

export interface ReadAgentAnalyticsOptions {
  instanceUrl: string
  botId: string
  token: string
  window: TranscriptWindow
  /** Days drawn in the trend charts. */
  chartWindowDays: number
  includeTests: boolean
  bulkDeleteFailureCount?: number | null
  rowCap?: number
  pageSize?: number
  timeBudgetMs?: number
  fetchImpl?: typeof fetch
  now?: () => number
}

export interface AgentAnalyticsRead {
  analytics: AgentAnalytics
  sessions: SessionMeta[]
  sampling: TranscriptSampling
}

/** Dataverse accepts `yyyy-MM-ddTHH:mm:ssZ`; milliseconds are rejected in some filters. */
export function toDataverseDateTime(iso: string): string {
  return iso.replace(/\.\d{3}Z$/, 'Z')
}

export function transcriptApiBase(instanceUrl: string): string {
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
}

export function transcriptHeaders(token: string, pageSize?: number): HeadersInit {
  const prefer = [
    ...(pageSize ? [`odata.maxpagesize=${pageSize}`] : []),
    'odata.include-annotations="Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded"',
  ].join(',')
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
    Prefer: prefer,
  }
}

/**
 * Filter for one agent's active transcripts in a window.
 *
 * `conversationstarttime` (UTC) is when the conversation began; `createdon` is when the row
 * was written, 30 minutes after the last activity. The window and the retention job both use
 * the start time. `statecode eq 0` skips deactivated rows. The bot ID is a validated GUID.
 */
export function agentTranscriptFilter(botId: string, window: TranscriptWindow): string {
  const parts = [
    `_bot_conversationtranscriptid_value eq ${botId}`,
    `conversationstarttime ge ${toDataverseDateTime(window.startIso)}`,
    ...(window.endIso ? [`conversationstarttime le ${toDataverseDateTime(window.endIso)}`] : []),
    'statecode eq 0',
  ]
  return parts.join(' and ')
}

/**
 * Reads one agent's transcripts a page at a time, newest conversation first, and folds each
 * conversation into analytics as soon as its rows are complete. Memory stays bounded by one
 * conversation, and the read stops at a hard row cap, page cap, or time budget. When it stops
 * early `sampling.truncated` is true so callers can say "sampled N of M".
 *
 * Rows are ordered by `conversationstarttime desc, name asc`; the rows of one conversation
 * share both values, so they arrive together even when they span pages.
 */
export async function readAgentAnalytics(options: ReadAgentAnalyticsOptions): Promise<AgentAnalyticsRead> {
  const rowCap = options.rowCap ?? TRANSCRIPT_ROW_CAP
  const pageSize = options.pageSize ?? TRANSCRIPT_PAGE_SIZE
  const budgetMs = options.timeBudgetMs ?? TRANSCRIPT_TIME_BUDGET_MS
  const clock = options.now ?? Date.now
  const startedAt = clock()

  const base = transcriptApiBase(options.instanceUrl)
  const initialUrl =
    `${base}/conversationtranscripts` +
    `?$select=${SELECT}` +
    `&$filter=${encodeURIComponent(agentTranscriptFilter(options.botId, options.window))}` +
    `&$orderby=${encodeURIComponent('conversationstarttime desc,name asc,conversationtranscriptid asc')}` +
    '&$count=true'

  const accumulator = new AnalyticsAccumulator({
    chartWindowDays: options.chartWindowDays,
    includeTests: options.includeTests,
    bulkDeleteFailureCount: options.bulkDeleteFailureCount ?? null,
    rowsOrderedByStart: true,
  })

  const headers = transcriptHeaders(options.token, pageSize)
  let totalRows: number | null = null
  let totalRowsExceedsLimit = false
  let oldestStartMs: number | null = null
  let rowsRead = 0

  const walk = await walkODataPages<RawTranscript>({
    initialUrl,
    pathPrefix: '/api/data/',
    maxItems: rowCap,
    maxPages: MAX_PAGES,
    collect: false,
    onError: 'partial',
    label: 'copilot-studio/transcripts',
    fetchPage: async (url) => {
      const page = await fetchODataJson<ODataPage<RawTranscript> & Record<string, unknown>>(url, {
        headers,
        timeoutMs: PAGE_TIMEOUT_MS,
        fetchImpl: options.fetchImpl,
        errorFactory: (status) => new TranscriptReadError(status),
      })
      if (totalRows === null && typeof page['@odata.count'] === 'number') {
        totalRows = page['@odata.count']
        totalRowsExceedsLimit = page['@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded'] === true
      }
      return page
    },
    onPage: (rows) => {
      rowsRead += rows.length
      accumulator.addRows(rows)
      for (const row of rows) {
        const ms = row.conversationstarttime ? Date.parse(row.conversationstarttime) : Number.NaN
        if (Number.isFinite(ms) && (oldestStartMs === null || ms < oldestStartMs)) oldestStartMs = ms
      }
      return clock() - startedAt > budgetMs ? 'stop' : undefined
    },
  })

  // Nothing was read and a page failed: that is a failed read, not an empty window.
  if (walk.error !== undefined && rowsRead === 0) throw walk.error

  const stopReason: TranscriptStopReason =
    walk.stopReason === 'item_cap'
      ? 'row_cap'
      : walk.stopReason === 'page_cap'
        ? 'page_cap'
        : walk.stopReason === 'stopped'
          ? 'time_budget'
          : walk.stopReason === 'invalid_next_link'
            ? 'invalid_next_link'
            : walk.stopReason === 'error'
              ? 'error'
              : 'exhausted'

  const { analytics, sessions } = accumulator.finish()
  return {
    analytics,
    sessions,
    sampling: {
      rowsRead,
      pagesRead: walk.pagesFetched,
      rowCap,
      totalRows,
      totalRowsExceedsLimit,
      truncated: stopReason !== 'exhausted',
      stopReason,
      windowStart: options.window.startIso,
      windowEnd: options.window.endIso ?? null,
      oldestConversationStart: oldestStartMs === null ? null : new Date(oldestStartMs).toISOString(),
    },
  }
}
