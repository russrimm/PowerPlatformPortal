import 'server-only'

import { NextResponse } from 'next/server'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { fetchODataJson } from '@/lib/dataversePagination'
import {
  readAgentAnalytics,
  TranscriptReadError,
  transcriptApiBase,
  transcriptHeaders,
  type AgentAnalyticsRead,
  type ReadAgentAnalyticsOptions,
} from './loader.server'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * Reads an agent's analytics once for requests that share a window, such as the three bot panels
 * that load together. The result is cached per caller, tenant, environment, agent, and window.
 * Callers must run {@link assertCanReadTranscripts} first on every request, so a cache hit never
 * serves someone who lost read access.
 */
export function readAgentAnalyticsShared(
  session: Parameters<typeof scopeCacheKey>[1],
  options: ReadAgentAnalyticsOptions,
): Promise<AgentAnalyticsRead> {
  return cache5min(
    scopeCacheKey('copilot-studio:transcript-read', session, {
      instanceUrl: options.instanceUrl,
      botId: options.botId,
      windowStart: options.window.startIso,
      windowEnd: options.window.endIso,
      chartWindowDays: options.chartWindowDays,
      includeTests: options.includeTests,
    }),
    () => readAgentAnalytics(options),
  )
}

/**
 * Confirms the caller can read this agent's transcripts with a one-row query. Routes run it on
 * every request so a revoked Bot Transcript Viewer role is reported as a permission problem,
 * not as an empty window. Throws {@link TranscriptReadError}; the upstream body is never kept.
 */
export async function assertCanReadTranscripts(instanceUrl: string, botId: string, token: string): Promise<void> {
  const filter = encodeURIComponent(`_bot_conversationtranscriptid_value eq ${botId}`)
  await fetchODataJson(
    `${transcriptApiBase(instanceUrl)}/conversationtranscripts?$select=conversationtranscriptid&$filter=${filter}&$top=1`,
    {
      headers: transcriptHeaders(token),
      timeoutMs: 15_000,
      errorFactory: (status) => new TranscriptReadError(status),
    },
  )
}

/**
 * Fixed, caller-safe responses for a failed transcript read, or `null` when the error is not
 * one this mapping covers. The upstream body is never included.
 */
export function transcriptReadFailureResponse(error: unknown): NextResponse | null {
  if (!(error instanceof TranscriptReadError)) return null

  if (error.status === 401 || error.status === 403) {
    // A Dataverse 401 is reported as 403: the portal session is fine, and a 401 from this origin
    // makes the browser treat the portal session as expired.
    return NextResponse.json(
      {
        error:
          'Permission needed: reading conversation transcripts requires the Bot Transcript Viewer security role in this environment.',
        code: 'permission_needed',
        permissionNeeded: { role: 'Bot Transcript Viewer', privilege: 'prvReadconversationtranscript' },
      },
      { status: 403, headers: NO_STORE },
    )
  }
  if (error.status === 404) {
    return NextResponse.json(
      {
        error:
          'This environment has no conversation transcript table. Transcripts are not written for Dataverse for Teams environments.',
        code: 'transcripts_unavailable',
      },
      { status: 404, headers: NO_STORE },
    )
  }
  if (error.status === 429) {
    return NextResponse.json(
      { error: 'Dataverse is throttling requests. Wait a moment and try again.', code: 'throttled' },
      { status: 429, headers: NO_STORE },
    )
  }
  return null
}
