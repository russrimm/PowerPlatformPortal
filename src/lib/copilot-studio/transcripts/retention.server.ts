import 'server-only'

import { fetchODataJson, ODataHttpError } from '@/lib/dataversePagination'
import { logger } from '@/lib/logger'
import type { TranscriptRetention } from '@/types/agentAnalytics'
import { transcriptApiBase, transcriptHeaders } from './loader.server'

export type { TranscriptRetention }

/**
 * What the environment does with old transcripts, read from the system jobs that Copilot
 * Studio creates: the recurring "Bulk Delete Conversation Transcript Records Older Than N
 * Month(s)" job (see "Change the default retention period" in the Power Apps transcripts article).
 * The result type documents the limits of this best-effort read.
 */
interface AsyncOperationRow {
  name?: string | null
  statecode?: number | null
  statuscode?: number | null
  createdon?: string | null
  postponeuntil?: string | null
}

// asyncoperation status reasons for a finished bulk delete run.
const STATUS_SUCCEEDED = 30
const STATUS_FAILED = 31
const STATUS_CANCELED = 32
// statecode 1 = Suspended: the recurring parent waiting for its next run.
const STATE_WAITING = 1
const BULK_DELETE_OPERATION_TYPE = 13
const MONTH_DAYS = 30

const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: MONTH_DAYS, year: 365 }

/** "… Older Than 1 Month" -> 30 days. Returns null when the name carries no age. */
export function parseRetentionFromJobName(name: string): { days: number; label: string } | null {
  const match = /older than\s+(\d+)\s*(day|week|month|year)s?/i.exec(name)
  if (!match) return null
  const count = Number.parseInt(match[1], 10)
  const unit = match[2].toLowerCase()
  if (!Number.isFinite(count) || count < 1) return null
  return { days: count * UNIT_DAYS[unit], label: `${count} ${unit}${count === 1 ? '' : 's'}` }
}

const UNREADABLE: TranscriptRetention = {
  status: 'unreadable',
  jobFound: false,
  retentionDays: null,
  retentionLabel: null,
  nextRunUtc: null,
  recentRuns: { succeeded: 0, failed: 0, canceled: 0 },
}

export async function probeTranscriptRetention(
  instanceUrl: string,
  token: string,
  fetchImpl?: typeof fetch,
): Promise<TranscriptRetention> {
  const filter = `operationtype eq ${BULK_DELETE_OPERATION_TYPE} and contains(name,'Conversation Transcript')`
  const url =
    `${transcriptApiBase(instanceUrl)}/asyncoperations` +
    `?$select=name,statecode,statuscode,createdon,postponeuntil` +
    `&$filter=${encodeURIComponent(filter)}` +
    `&$orderby=${encodeURIComponent('createdon desc')}&$top=30`

  let rows: AsyncOperationRow[]
  try {
    const page = await fetchODataJson<{ value?: AsyncOperationRow[] }>(url, {
      headers: transcriptHeaders(token),
      timeoutMs: 10_000,
      retries: 0,
      fetchImpl,
    })
    rows = Array.isArray(page.value) ? page.value : []
  } catch (error) {
    // Only the status is logged: the upstream body can name users, roles and records.
    if (error instanceof ODataHttpError) logger.warn(`[Transcript retention probe] Read failed (${error.status})`)
    return UNREADABLE
  }

  const waiting = rows.find((row) => row.statecode === STATE_WAITING)
  const named = waiting ?? rows.find((row) => parseRetentionFromJobName(row.name ?? ''))
  const parsed = named?.name ? parseRetentionFromJobName(named.name) : null

  const recentRuns = { succeeded: 0, failed: 0, canceled: 0 }
  for (const row of rows) {
    if (row.statuscode === STATUS_SUCCEEDED) recentRuns.succeeded++
    else if (row.statuscode === STATUS_FAILED) recentRuns.failed++
    else if (row.statuscode === STATUS_CANCELED) recentRuns.canceled++
  }

  return {
    status: 'ok',
    jobFound: rows.length > 0,
    retentionDays: parsed?.days ?? null,
    retentionLabel: parsed?.label ?? null,
    nextRunUtc: waiting?.postponeuntil ?? null,
    recentRuns,
  }
}
