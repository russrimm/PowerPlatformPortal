import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { describeTranscriptCoverage } from '@/app/power-platform/copilot-studio/[agentId]/components/coverageText'
import { readAgentAnalytics, TranscriptReadError } from '@/lib/copilot-studio/transcripts/loader.server'
import { parseRetentionFromJobName, probeTranscriptRetention } from '@/lib/copilot-studio/transcripts/retention.server'
import { deriveAnalytics, type RawTranscript } from '@/lib/power-platform/agentAnalytics'

const BOT = '00000000-0000-4000-8000-0000000000b1'
const ORG = 'https://fabrikam-dev.crm.dynamics.com'
const USER_OBJECT_ID = '00000000-0000-4000-8000-0000000000a1'

const startedAt = Math.floor(Date.now() / 1000) - 2 * 86_400
const iso = (offsetSeconds = 0) => new Date((startedAt + offsetSeconds) * 1000).toISOString()

function message(role: 0 | 1, text: string, offset: number, entra = false) {
  return {
    type: 'message',
    id: `m-${role}-${offset}`,
    channelId: 'msteams',
    from: { role, id: role === 1 ? 'hashed-user' : 'bot', ...(entra && role === 1 ? { aadObjectId: USER_OBJECT_ID } : {}) },
    text,
    timestamp: startedAt + offset,
  }
}

function trace(valueType: string, value: Record<string, unknown>, offset: number) {
  return { type: 'trace', valueType, value, from: { role: 0 }, timestamp: startedAt + offset }
}

function transcript(id: string, activities: unknown[]): RawTranscript {
  return {
    conversationtranscriptid: id,
    name: `session-${id}`,
    createdon: iso(600),
    conversationstarttime: iso(0),
    schematype: 'Microsoft.PowerVirtualAgents.Conversation',
    schemaversion: '0.2.2',
    metadata: JSON.stringify({ BotId: BOT }),
    content: JSON.stringify(activities),
  }
}

const resolved = transcript('1', [
  message(1, 'Where is my order?', 0, true),
  trace('DynamicPlanStepTriggered', { stepId: 's1', toolId: 'fab.connector.Orders', type: 'connector' }, 1),
  trace('DynamicPlanStepFinished', { stepId: 's1', state: 'completed' }, 2),
  trace('DynamicPlanStepTriggered', { stepId: 's2', toolId: 'fab.knowledge.Faq', type: 'knowledge' }, 3),
  trace('DynamicPlanStepFinished', { stepId: 's2', state: 'completed' }, 4),
  trace('KnowledgeTraceData', { stepId: 's2', resultCount: 4 }, 4),
  message(0, 'It ships tomorrow.', 5),
  trace('SessionInfo', { outcome: 'Resolved', type: 'Engaged', turnCount: 1 }, 6),
])

const escalated = transcript('2', [
  message(1, 'This is wrong', 0),
  trace('UnknownIntent', {}, 1),
  trace('DynamicPlanStepTriggered', { stepId: 's1', toolId: 'fab.connector.Orders', type: 'connector' }, 2),
  trace('DynamicPlanStepFinished', { stepId: 's1', state: 'failed' }, 3),
  trace('ErrorCode', { errorCode: 'ContentFiltered', errorMessage: 'private detail' }, 3),
  trace('DynamicPlanStepTriggered', { stepId: 's2', toolId: 'fab.knowledge.Faq', type: 'knowledge' }, 4),
  trace('DynamicPlanStepFinished', { stepId: 's2', state: 'completed' }, 5),
  trace('KnowledgeTraceData', { stepId: 's2', resultCount: 0 }, 5),
  message(0, 'Let me hand you over.', 6),
  { type: 'handoff', from: { role: 0 }, timestamp: startedAt + 7 },
  trace('SessionInfo', { outcome: 'Escalated', type: 'Engaged', turnCount: 1 }, 8),
])

describe('transcript quality signals', () => {
  it('counts escalations, fallbacks, tool calls, knowledge searches, errors and signed-in users', () => {
    const { analytics } = deriveAnalytics([resolved, escalated], { chartWindowDays: 30, includeTests: false })
    const quality = analytics.quality

    expect(analytics.outcomes).toMatchObject({ resolved: 1, escalated: 1 })
    expect(quality.escalatedSessions).toBe(1)
    expect(quality.escalationRate).toBe(50)
    expect(quality.fallbackSessions).toBe(1)
    expect(quality.unknownIntentTurns).toBeGreaterThanOrEqual(1)
    expect(quality.sessionsWithEntraUser).toBe(1)
    expect(quality.sessionsWithoutEntraUser).toBe(1)
    expect(quality.toolCalls).toMatchObject({ sessions: 2, total: 2, failed: 1 })
    expect(quality.toolCalls.byTool[0]).toMatchObject({ calls: 2, failures: 1 })
    expect(quality.knowledge).toMatchObject({ sessions: 2, searches: 2, searchesWithResultCount: 2, searchesWithNoResults: 1 })
    expect(quality.systemErrors.byCode).toEqual([{ code: 'ContentFiltered', count: 1 }])
    expect(JSON.stringify(analytics)).not.toContain('private detail')
  })

  it('reports no rates when there are no sessions instead of zero', () => {
    const { analytics } = deriveAnalytics([], { chartWindowDays: 30, includeTests: false })
    expect(analytics.quality.escalationRate).toBeNull()
    expect(analytics.quality.fallbackRate).toBeNull()
  })
})

describe('transcript sampling', () => {
  const page = (rows: RawTranscript[], extra: Record<string, unknown> = {}) =>
    Response.json({ value: rows, '@odata.count': 7, ...extra })

  it('reads every page when the window fits and says so', async () => {
    const fetchImpl = vi.fn(async () => page([resolved, escalated])) as unknown as typeof fetch

    const read = await readAgentAnalytics({
      instanceUrl: ORG, botId: BOT, token: 't', window: { startIso: iso(-3600) }, chartWindowDays: 30, includeTests: false, fetchImpl,
    })

    expect(read.sampling).toMatchObject({ rowsRead: 2, truncated: false, stopReason: 'exhausted', totalRows: 7 })
    expect(read.sampling.oldestConversationStart).toBe(iso(0))
  })

  it('stops at the row cap and reports a sample', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      return page([resolved, escalated], { '@odata.nextLink': `${ORG}/api/data/v9.2/conversationtranscripts?$skiptoken=${calls}` })
    }) as unknown as typeof fetch

    const read = await readAgentAnalytics({
      instanceUrl: ORG, botId: BOT, token: 't', window: { startIso: iso(-3600) }, chartWindowDays: 30, includeTests: false,
      fetchImpl, rowCap: 4, pageSize: 2,
    })

    expect(read.sampling).toMatchObject({ truncated: true, stopReason: 'row_cap' })
    expect(read.sampling.rowsRead).toBeGreaterThanOrEqual(4)
  })

  it('refuses a continuation link that leaves the organization before sending the token', async () => {
    const fetchImpl = vi.fn(async () =>
      page([resolved], { '@odata.nextLink': 'https://attacker.example.test/api/data/v9.2/conversationtranscripts?x=1' }),
    ) as unknown as typeof fetch

    const read = await readAgentAnalytics({
      instanceUrl: ORG, botId: BOT, token: 'secret-token', window: { startIso: iso(-3600) }, chartWindowDays: 30, includeTests: false, fetchImpl,
    })

    expect(read.sampling).toMatchObject({ truncated: true, stopReason: 'invalid_next_link' })
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledTimes(1)
  })

  it('treats a failed first page as a failed read, not an empty window', async () => {
    const fetchImpl = vi.fn(async () => new Response('private text', { status: 500 })) as unknown as typeof fetch

    await expect(readAgentAnalytics({
      instanceUrl: ORG, botId: BOT, token: 't', window: { startIso: iso(-3600) }, chartWindowDays: 30, includeTests: false,
      fetchImpl,
    })).rejects.toBeInstanceOf(TranscriptReadError)
  })
})

describe('transcript retention', () => {
  it('reads the age limit from the retention job name', () => {
    expect(parseRetentionFromJobName('Bulk Delete Conversation Transcript Records Older Than 1 Month(s)')).toEqual({ days: 30, label: '1 month' })
    expect(parseRetentionFromJobName('Older than 2 weeks')).toEqual({ days: 14, label: '2 weeks' })
    expect(parseRetentionFromJobName('Delete everything')).toBeNull()
  })

  it('summarizes the retention job and counts failed runs', async () => {
    const fetchImpl = vi.fn(async () => Response.json({
      value: [
        { name: 'Bulk Delete Conversation Transcript Records Older Than 1 Month(s)', statecode: 1, statuscode: 10, postponeuntil: '2026-12-20T00:00:00Z' },
        { name: 'Bulk Delete Conversation Transcript Records Older Than 1 Month(s)', statecode: 3, statuscode: 30 },
        { name: 'Bulk Delete Conversation Transcript Records Older Than 1 Month(s)', statecode: 3, statuscode: 31 },
      ],
    })) as unknown as typeof fetch

    const retention = await probeTranscriptRetention(ORG, 't', fetchImpl)

    expect(retention).toMatchObject({
      status: 'ok', jobFound: true, retentionDays: 30, nextRunUtc: '2026-12-20T00:00:00Z',
      recentRuns: { succeeded: 1, failed: 1, canceled: 0 },
    })
  })

  it('reports retention as unreadable when the caller cannot read system jobs', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 403 })) as unknown as typeof fetch
    expect(await probeTranscriptRetention(ORG, 't', fetchImpl)).toMatchObject({ status: 'unreadable', jobFound: false })
  })
})

describe('coverage text', () => {
  it('warns when the window is cut by retention and when figures describe a sample', () => {
    const notices = describeTranscriptCoverage({
      windowDays: 30,
      sampling: {
        rowsRead: 1500, pagesRead: 15, rowCap: 1500, totalRows: 5000, totalRowsExceedsLimit: true, truncated: true,
        stopReason: 'row_cap', windowStart: iso(0), windowEnd: null, oldestConversationStart: iso(0),
      },
      retention: {
        status: 'ok', jobFound: true, retentionDays: 7, retentionLabel: '1 week', nextRunUtc: null,
        recentRuns: { succeeded: 2, failed: 1, canceled: 0 },
      },
    })

    expect(notices.sample).toMatch(/Sampled 1,500 of 5,000\+ transcript rows/)
    expect(notices.retention?.tone).toBe('warning')
    expect(notices.retention?.text).toMatch(/cut to about 7 days/)
    expect(notices.retention?.text).toMatch(/1 of the last 3 retention runs failed/)
  })
})
