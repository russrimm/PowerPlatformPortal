import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  getDataverseTokenForUser: vi.fn(),
  hasPermissionForSession: vi.fn(),
  requireCsrf: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  FORBIDDEN_RESPONSE: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  hasPermissionForSession: mocks.hasPermissionForSession,
  requireCsrf: mocks.requireCsrf,
  reauthRequiredResponse: () => Response.json({ error: 'reauth_required' }, { status: 401 }),
  createErrorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}))
vi.mock('@/lib/dataverseToken', () => ({ getDataverseTokenForUser: mocks.getDataverseTokenForUser }))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))

const botRoute = await import('@/app/api/power-platform/dataverse/analytics/bot/route')
const csatRoute = await import('@/app/api/power-platform/dataverse/analytics/csat/route')
const topicsRoute = await import('@/app/api/power-platform/dataverse/analytics/topics/route')
const parseRoute = await import('@/app/api/power-platform/dataverse/analytics/parse-transcript/route')

const ORG = 'https://contoso.crm.dynamics.com'
const BOT = '00000000-0000-4000-8000-000000000001'
const TRANSCRIPT = '00000000-0000-4000-8000-0000000000aa'
const MARKER = 'DISTINCTIVE-TRANSCRIPT-MARKER-7f3a'
const UPSTREAM_MARKER = 'UPSTREAM-ERROR-BODY-MARKER-91c2'
const NOW_S = Math.floor(Date.now() / 1000)
const INJECTION = `${BOT})?$expand=owninguser&x=(`

const fetchMock = vi.fn<typeof fetch>()
const logged: unknown[][] = []

// Retry-After: 0 keeps the shared 429/5xx retry loop from sleeping in tests.
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: status === 429 || status >= 500 ? { 'retry-after': '0' } : {} })

const post = (path: string, body: unknown) =>
  new NextRequest(`https://portal.example.test/api/power-platform/dataverse/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const guid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

interface RowOptions {
  name?: string
  /** Epoch seconds of the first activity. */
  t?: number
  outcome?: string
  topics?: string[]
  csat?: number
  handoff?: boolean
  batchId?: number
  /** Adds numeric `score`/`value`/`rating` fields and a channelData topic that are not ratings or topics. */
  noise?: boolean
  doubleEncoded?: boolean
}

/** Activities in the live shape: kinds in valueType, numeric roles, epoch-second timestamps. */
function activitiesFor(t: number, o: RowOptions): unknown[] {
  const at = (offset: number) => ({ timestamp: t + offset, timestampMs: (t + offset) * 1000 })
  const list: unknown[] = [
    { type: 'trace', valueType: 'ConversationInfo', ...at(0), from: { role: 0 }, value: { isDesignMode: false, locale: 'en-US' } },
    { type: 'message', ...at(1), from: { id: 'hashed-user', role: 1 }, text: `${MARKER} question` },
  ]
  for (const topic of o.topics ?? []) {
    list.push({
      type: 'trace',
      valueType: 'IntentRecognition',
      ...at(1),
      from: { role: 0 },
      value: { triggeredIntent: { topicName: topic, score: 0.97 }, score: 0.97 },
    })
  }
  if (o.noise) {
    list.push({
      type: 'trace',
      valueType: 'VariableAssignment',
      ...at(1),
      from: { role: 0 },
      value: { name: 'Topic.Score', value: 4, newValue: 4 },
    })
  }
  list.push({
    type: 'message',
    ...at(2),
    from: { role: 0 },
    text: 'answer',
    ...(o.noise ? { channelData: { topicName: 'Ghost topic', score: 5, rating: 5 } } : {}),
  })
  if (o.csat !== undefined) {
    list.push({ type: 'trace', valueType: 'CSATSurveyRequest', ...at(3), from: { role: 0 }, value: {} })
    list.push({
      type: 'trace',
      valueType: 'CSATSurveyResponse',
      ...at(4),
      from: { role: 1 },
      value: { score: o.csat, comment: `${MARKER} feedback` },
    })
  }
  if (o.handoff) list.push({ type: 'event', name: 'handoff.initiate', ...at(3), from: { role: 0 } })
  list.push({
    type: 'trace',
    valueType: 'SessionInfo',
    ...at(5),
    from: { role: 0 },
    value: { type: 'Engaged', outcome: o.outcome ?? 'Resolved', turnCount: 1 },
  })
  return list
}

function row(i: number, o: RowOptions = {}) {
  const t = o.t ?? NOW_S - 3600 - i * 60
  const start = new Date(t * 1000).toISOString()
  const raw = JSON.stringify({ activities: activitiesFor(t, o) })
  return {
    conversationtranscriptid: guid(i),
    name: o.name ?? `conv-${i}`,
    conversationstarttime: start,
    createdon: start,
    modifiedon: start,
    schematype: 'powervirtualagents',
    schemaversion: '0.2.2',
    statecode: 0,
    _bot_conversationtranscriptid_value: BOT,
    metadata: JSON.stringify({ BotId: BOT, BatchId: o.batchId ?? 1 }),
    content: o.doubleEncoded ? JSON.stringify({ text: raw }) : raw,
  }
}

const urlOf = (input: unknown) => decodeURIComponent(String(input))
const isSessions = (url: string) => url.includes('/msdyn_botsessions?')
const isRecord = (url: string) => url.includes('/conversationtranscripts(')
const isAccessProbe = (url: string) => url.includes('/conversationtranscripts?') && url.includes('$top=1')
const isRead = (url: string) => url.includes('/conversationtranscripts?') && url.includes('$count=true')
const reads = () => fetchMock.mock.calls.map(([input]) => urlOf(input)).filter(isRead)

function install(handlers: {
  probe?: () => Response
  read?: (url: string, call: number) => Response
  sessions?: () => Response
  record?: (url: string) => Response
} = {}) {
  let readCalls = 0
  fetchMock.mockImplementation(async (input) => {
    const url = urlOf(input)
    if (isSessions(url)) return handlers.sessions ? handlers.sessions() : json({ value: [], '@odata.count': 0 })
    if (isRecord(url)) return handlers.record ? handlers.record(url) : json(row(1, { topics: ['Billing'], csat: 4 }))
    if (isAccessProbe(url)) return handlers.probe ? handlers.probe() : json({ value: [] })
    if (isRead(url) || (url.includes('/conversationtranscripts') && url.includes('skiptoken'))) {
      readCalls++
      return handlers.read ? handlers.read(url, readCalls) : json({ value: [row(0), row(1)], '@odata.count': 2 })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
}

let userSequence = 0

beforeEach(() => {
  vi.resetAllMocks()
  logged.length = 0
  // A distinct caller per test keeps the caller-scoped read cache from carrying over between cases.
  mocks.verifyAuth.mockResolvedValue({ user: { id: `user-${++userSequence}`, tenantId: 'tenant-a' } })
  mocks.getDataverseTokenForUser.mockResolvedValue('fixture-dv-context')
  mocks.hasPermissionForSession.mockReturnValue(true)
  mocks.requireCsrf.mockReturnValue(null)
  vi.stubGlobal('fetch', fetchMock)
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args) })
  }
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const adapters = [
  { name: 'bot', handler: botRoute.POST, path: 'analytics/bot' },
  { name: 'csat', handler: csatRoute.POST, path: 'analytics/csat' },
  { name: 'topics', handler: topicsRoute.POST, path: 'analytics/topics' },
]
const valid = { instanceUrl: ORG, botId: BOT }

describe.each(adapters.map((adapter) => [adapter.name, adapter] as const))('%s analytics adapter', (_name, { handler, path }) => {
  it('requires a session, the read permission, and a valid body before any Dataverse work', async () => {
    mocks.verifyAuth.mockResolvedValueOnce(null)
    expect((await handler(post(path, valid))).status).toBe(401)
    mocks.hasPermissionForSession.mockReturnValueOnce(false)
    expect((await handler(post(path, valid))).status).toBe(403)
    expect((await handler(post(path, { ...valid, botId: 'not-a-guid' }))).status).toBe(400)
    expect((await handler(post(path, { ...valid, botId: INJECTION }))).status).toBe(400)
    expect((await handler(post(path, { ...valid, instanceUrl: 'https://evil.example.test' }))).status).toBe(400)
    expect(
      (await handler(post(path, { ...valid, startDate: '2026-02-01T00:00:00Z', endDate: '2026-01-01T00:00:00Z' }))).status,
    ).toBe(400)
    expect(mocks.getDataverseTokenForUser).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks the user to sign in again when no Dataverse token is available', async () => {
    mocks.getDataverseTokenForUser.mockResolvedValueOnce(null)
    const response = await handler(post(path, valid))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ requiresAuth: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads a bounded, ordered, paged window of active rows by conversationstarttime', async () => {
    install()
    const response = await handler(
      post(path, { ...valid, startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-30T00:00:00.000Z' }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const [read] = reads()
    expect(read).toContain('/api/data/v9.2/conversationtranscripts?')
    expect(read).toContain(`_bot_conversationtranscriptid_value eq ${BOT}`)
    expect(read).toContain('conversationstarttime ge 2026-11-01T00:00:00Z')
    expect(read).toContain('conversationstarttime le 2026-11-30T00:00:00Z')
    expect(read).toContain('statecode eq 0')
    expect(read).toContain('$orderby=conversationstarttime desc,name asc,conversationtranscriptid asc')
    expect(read).toContain('$count=true')
    expect(read).not.toContain('createdon ge')
    expect(read).not.toContain('$top=5000')
    const readCall = fetchMock.mock.calls.find(([input]) => isRead(urlOf(input)))
    expect(new Headers(readCall?.[1]?.headers).get('prefer')).toContain('odata.maxpagesize=100')
    const body = await response.json()
    expect(body.sampling).toMatchObject({ rowsRead: 2, totalRows: 2, truncated: false, stopReason: 'exhausted' })
    expect(body.truncated).toBe(false)
    expect(body.partial).toBe(false)
  })

  it('discloses a sample when the row cap is reached', async () => {
    install({
      read: (_url, call) => json({
        value: Array.from({ length: 100 }, (_, i) => row(call * 100 + i)),
        '@odata.count': 5000,
        '@odata.nextLink': `${ORG}/api/data/v9.2/conversationtranscripts?$skiptoken=page${call}`,
      }),
    })
    const body = await (await handler(post(path, valid))).json()
    expect(body.sampling).toMatchObject({ rowsRead: 1500, rowCap: 1500, totalRows: 5000, truncated: true, stopReason: 'row_cap' })
    expect(body.truncated).toBe(true)
    expect(body.partial).toBe(true)
  }, 30_000)

  it('reports a read denial as Permission needed and echoes nothing upstream', async () => {
    install({ probe: () => json({ error: { message: `${UPSTREAM_MARKER} denied` } }, 403) })
    const response = await handler(post(path, valid))
    expect(response.status).toBe(403)
    const text = await response.text()
    expect(text).not.toContain(UPSTREAM_MARKER)
    expect(JSON.parse(text)).toMatchObject({
      code: 'permission_needed',
      permissionNeeded: { role: 'Bot Transcript Viewer', privilege: 'prvReadconversationtranscript' },
    })
    expect(reads()).toHaveLength(0)
  })

  it('maps a Dataverse 401 to 403 so the browser does not sign the user out', async () => {
    install({ probe: () => json({}, 401) })
    expect((await handler(post(path, valid))).status).toBe(403)
  })

  it('reports an environment without the transcript table as unavailable', async () => {
    install({ probe: () => json({ error: { message: UPSTREAM_MARKER } }, 404) })
    const response = await handler(post(path, valid))
    expect(response.status).toBe(404)
    const text = await response.text()
    expect(JSON.parse(text).code).toBe('transcripts_unavailable')
    expect(text).not.toContain(UPSTREAM_MARKER)
  })

  it('passes throttling through as 429', async () => {
    install({ probe: () => json({}, 429) })
    expect((await handler(post(path, valid))).status).toBe(429)
  })

  it('returns a fixed message for an unexpected upstream failure and never echoes its body', async () => {
    install({ probe: () => json({ error: { message: UPSTREAM_MARKER } }, 500) })
    const response = await handler(post(path, valid))
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(await response.text()).not.toContain(UPSTREAM_MARKER)
  })

  it('treats a failed first page as a failure, not as an empty window', async () => {
    install({ read: () => json({ error: { message: UPSTREAM_MARKER } }, 500) })
    const response = await handler(post(path, valid))
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(await response.text()).not.toContain(UPSTREAM_MARKER)
  })

  it('does not write transcript text or upstream bodies to the logs, or return transcript text', async () => {
    install({ probe: () => json({ error: { message: UPSTREAM_MARKER } }, 500) })
    await handler(post(path, valid))
    install({ read: () => json({ value: [row(0, { csat: 5, topics: ['Billing'] })], '@odata.count': 1 }) })
    const text = await (await handler(post(path, valid))).text()
    install({ read: () => json({ error: { message: UPSTREAM_MARKER } }, 500) })
    await handler(post(path, valid))
    expect(text).not.toContain(MARKER)
    expect(JSON.stringify(logged)).not.toContain(UPSTREAM_MARKER)
    expect(JSON.stringify(logged)).not.toContain(MARKER)
  })
})

describe('bot, topics, and CSAT adapters sharing one read', () => {
  const window = { startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-30T00:00:00.000Z' }
  const body = { ...valid, ...window }

  it('read the window once when the three panels load together', async () => {
    install()
    const responses = await Promise.all([
      botRoute.POST(post('analytics/bot', body)),
      topicsRoute.POST(post('analytics/topics', body)),
      csatRoute.POST(post('analytics/csat', body)),
    ])
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200])
    expect(reads()).toHaveLength(1)
  })

  it('still checks read access for every request, so a revoked role is honored on a cache hit', async () => {
    install()
    expect((await botRoute.POST(post('analytics/bot', body))).status).toBe(200)
    const readsBefore = reads().length
    install({ probe: () => json({}, 403) })
    const denied = await topicsRoute.POST(post('analytics/topics', body))
    expect(denied.status).toBe(403)
    expect(await denied.json()).toMatchObject({ code: 'permission_needed' })
    expect(reads().length).toBe(readsBefore)
  })
})

describe('POST /api/power-platform/dataverse/analytics/bot', () => {
  const requestBot = () => post('analytics/bot', valid)

  it('maps the engine to the conversation block: numeric roles, epoch seconds, batches counted once', async () => {
    const splitStart = NOW_S - 7200
    install({
      read: () => json({
        value: [
          row(0, { outcome: 'Resolved' }),
          row(1, { outcome: 'Escalated', handoff: true }),
          row(2, { name: 'split', t: splitStart, batchId: 1 }),
          row(3, { name: 'split', t: splitStart, batchId: 2 }),
        ],
        '@odata.count': 4,
      }),
    })
    const body = await (await botRoute.POST(requestBot())).json()
    expect(body.success).toBe(true)
    expect(body.botId).toBe(BOT)
    expect(body.conversation).toMatchObject({
      botId: BOT,
      totalConversations: 3,
      averageMessagesPerConversation: 2.67,
      averageUserMessagesPerConversation: 1.33,
      averageDurationSeconds: 1,
      escalatedCount: 1,
      escalationRate: 33.33,
    })
    const perDay = body.conversation.conversationsByDay as Array<{ date: string; count: number }>
    expect(perDay.every((point) => /^\d{4}-\d{2}-\d{2}$/.test(point.date) && point.count > 0)).toBe(true)
    expect(perDay.reduce((sum, point) => sum + point.count, 0)).toBe(3)
    expect(body.sampling).toMatchObject({ rowsRead: 4, truncated: false })
    expect(body.conversation.sampling).toMatchObject({ rowsRead: 4 })
    expect(body.conversation.truncated).toBe(false)
  })

  it('reads double-encoded content and string roles from older runtimes', async () => {
    const legacy = row(0, { doubleEncoded: true })
    install({ read: () => json({ value: [legacy], '@odata.count': 1 }) })
    const body = await (await botRoute.POST(requestBot())).json()
    expect(body.conversation).toMatchObject({
      totalConversations: 1,
      averageUserMessagesPerConversation: 1,
      averageDurationSeconds: 1,
    })
  })

  it('reads the bot-session table with a bounded query and reports its outcomes', async () => {
    install({
      sessions: () => json({
        value: [
          { createdon: '2026-11-02T10:00:00Z', msdyn_sessionoutcome: 'Resolved', msdyn_starttime: '2026-11-02T10:00:00Z', msdyn_endtime: '2026-11-02T10:00:30Z' },
          { createdon: '2026-11-02T11:00:00Z', msdyn_sessionoutcome: 'Resolved' },
        ],
        '@odata.count': 2,
      }),
    })
    const body = await (await botRoute.POST(requestBot())).json()
    const sessionCall = fetchMock.mock.calls.map(([input]) => urlOf(input)).find(isSessions) ?? ''
    expect(sessionCall).toContain(`_msdyn_botid_value eq ${BOT}`)
    expect(sessionCall).toContain('$top=1000')
    expect(sessionCall).toContain('$count=true')
    expect(body.session).toMatchObject({
      totalSessions: 2,
      averageSessionDurationSeconds: 30,
      outcomeBreakdown: [{ outcome: 'Resolved', count: 2, percentage: 100 }],
      truncated: false,
    })
    expect(body.partial).toBe(false)
  })

  it('flags the session block as partial when more rows exist than were read', async () => {
    install({
      sessions: () => json({ value: [{ createdon: '2026-11-02T10:00:00Z', msdyn_sessionoutcome: 'Resolved' }], '@odata.count': 4000 }),
    })
    const body = await (await botRoute.POST(requestBot())).json()
    expect(body.session.truncated).toBe(true)
    expect(body.partial).toBe(true)
    expect(body.truncated).toBe(false)
  })

  it('keeps the conversation block when the session table fails, without echoing anything', async () => {
    install({ sessions: () => json({ error: { message: UPSTREAM_MARKER } }, 403) })
    const response = await botRoute.POST(requestBot())
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(UPSTREAM_MARKER)
    const body = JSON.parse(text)
    expect(body.conversation.totalConversations).toBe(2)
    expect(body.session).toMatchObject({ totalSessions: 0 })
    expect(body.session.note).toContain('Session data not available')
    expect(JSON.stringify(logged)).not.toContain(UPSTREAM_MARKER)
  })
})

describe('POST /api/power-platform/dataverse/analytics/csat', () => {
  it('takes ratings only from CSATSurveyResponse, never from scores or numeric value fields', async () => {
    install({
      read: () => json({
        value: [
          row(0, { csat: 4 }),
          row(1, { csat: 5 }),
          row(2, { csat: 4 }),
          row(3, { topics: ['Greeting'], noise: true }),
          row(4, { topics: ['Greeting'], noise: true }),
        ],
        '@odata.count': 5,
      }),
    })
    const body = await (await csatRoute.POST(post('analytics/csat', valid))).json()
    expect(body).toMatchObject({
      success: true,
      botId: BOT,
      totalConversations: 5,
      totalRatedConversations: 3,
      ratingAverage: 4.33,
      ratingMin: 4,
      ratingMax: 5,
      ratings: [
        { rating: '4', count: 2, percentage: 66.67 },
        { rating: '5', count: 1, percentage: 33.33 },
      ],
    })
  })

  it('reports no ratings when a transcript only carries intent scores and numeric values', async () => {
    install({ read: () => json({ value: [row(0, { topics: ['Greeting'], noise: true })], '@odata.count': 1 }) })
    const body = await (await csatRoute.POST(post('analytics/csat', valid))).json()
    expect(body).toMatchObject({
      totalConversations: 1,
      totalRatedConversations: 0,
      ratingAverage: null,
      ratingMin: null,
      ratingMax: null,
      ratings: [],
    })
  })
})

describe('POST /api/power-platform/dataverse/analytics/topics', () => {
  it('builds topics from IntentRecognition and ignores channelData topic names', async () => {
    install({
      read: () => json({
        value: [
          row(0, { topics: ['Billing', 'Billing'], noise: true }),
          row(1, { topics: ['Billing', 'Greeting'] }),
          row(2, { topics: ['Greeting'], noise: true }),
          row(3),
        ],
        '@odata.count': 4,
      }),
    })
    const body = await (await topicsRoute.POST(post('analytics/topics', valid))).json()
    expect(body).toMatchObject({ success: true, botId: BOT, totalConversations: 4 })
    expect(body.topics).toEqual([
      { topicName: 'Billing', conversations: 2, mentions: 3, percentageOfConversations: 50 },
      { topicName: 'Greeting', conversations: 2, mentions: 2, percentageOfConversations: 50 },
    ])
    expect(JSON.stringify(body)).not.toContain('Ghost topic')
  })

  it('returns an empty topic list when no transcript triggered a topic', async () => {
    install({ read: () => json({ value: [row(0)], '@odata.count': 1 }) })
    const body = await (await topicsRoute.POST(post('analytics/topics', valid))).json()
    expect(body.topics).toEqual([])
    expect(body.totalConversations).toBe(1)
  })
})

describe('POST /api/power-platform/dataverse/analytics/parse-transcript', () => {
  const request = (body: unknown = { instanceUrl: ORG, transcriptId: TRANSCRIPT }) => post('analytics/parse-transcript', body)
  const recordUrl = () => fetchMock.mock.calls.map(([input]) => urlOf(input)).find(isRecord) ?? ''

  it('requires a session, the read permission, and a GUID transcript id before any Dataverse work', async () => {
    mocks.verifyAuth.mockResolvedValueOnce(null)
    expect((await parseRoute.POST(request())).status).toBe(401)
    mocks.hasPermissionForSession.mockReturnValueOnce(false)
    expect((await parseRoute.POST(request())).status).toBe(403)
    for (const transcriptId of ['not-a-guid', `${TRANSCRIPT})?$expand=owninguser&x=(`, `${TRANSCRIPT}/../bots`, '']) {
      expect((await parseRoute.POST(request({ instanceUrl: ORG, transcriptId }))).status).toBe(400)
    }
    expect((await parseRoute.POST(request({ instanceUrl: 'https://evil.example.test', transcriptId: TRANSCRIPT }))).status).toBe(400)
    expect(mocks.getDataverseTokenForUser).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads the record by GUID with an explicit column list and parses the live shape', async () => {
    const t = NOW_S - 600
    install({
      record: () => json(row(1, { t, topics: ['Billing'], csat: 4, outcome: 'Escalated', noise: true, doubleEncoded: true })),
    })
    const response = await parseRoute.POST(request())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(recordUrl()).toContain(`/api/data/v9.2/conversationtranscripts(${TRANSCRIPT})?$select=`)
    for (const column of ['statecode', 'content', 'metadata', '_bot_conversationtranscriptid_value', 'conversationstarttime']) {
      expect(recordUrl()).toContain(column)
    }
    const body = await response.json()
    expect(body).toMatchObject({
      success: true,
      transcriptId: guid(1),
      topics: ['Billing'],
      wasEscalated: true,
      csatRating: 4,
      truncated: false,
    })
    expect(body.messages[0]).toMatchObject({
      role: 'user',
      text: `${MARKER} question`,
      timestamp: new Date((t + 1) * 1000).toISOString(),
      type: 'message',
      attachmentCount: 0,
    })
    expect(body.messages[1]).toMatchObject({ role: 'bot', text: 'answer', timestamp: new Date((t + 2) * 1000).toISOString() })
    expect(body.messageCount).toBe(body.messages.length)
    expect(JSON.stringify(body)).not.toContain('Ghost topic')
  })

  it('reads a rating only from CSATSurveyResponse and detects a handoff event', async () => {
    install({ record: () => json(row(1, { topics: ['Greeting'], noise: true, handoff: true })) })
    const body = await (await parseRoute.POST(request())).json()
    expect(body.csatRating).toBeNull()
    expect(body.wasEscalated).toBe(true)
  })

  it('does not serve a record that is not an agent transcript or is deactivated', async () => {
    install({ record: () => json({ ...row(1), _bot_conversationtranscriptid_value: null }) })
    const orphan = await parseRoute.POST(request())
    expect(orphan.status).toBe(404)
    expect(await orphan.json()).toMatchObject({ code: 'transcript_not_found' })

    install({ record: () => json({ ...row(1), statecode: 1 }) })
    expect((await parseRoute.POST(request())).status).toBe(404)
  })

  it('bounds the response: at most 500 messages, 2000 characters of text, and says so', async () => {
    const many = Array.from({ length: 600 }, (_, i) => ({
      type: 'message',
      timestamp: NOW_S + i,
      from: { role: i % 2 },
      text: i === 0 ? 'x'.repeat(3000) : `m${i}`,
    }))
    install({ record: () => json({ ...row(1), content: JSON.stringify({ activities: many }) }) })
    const body = await (await parseRoute.POST(request())).json()
    expect(body.truncated).toBe(true)
    expect(body.messageCount).toBe(600)
    expect(body.messages).toHaveLength(500)
    expect(body.messages[0].text).toHaveLength(2000)
  })

  it('marks a clipped message as truncated even when the message count fits', async () => {
    const activities = [{ type: 'message', timestamp: NOW_S, from: { role: 1 }, text: 'y'.repeat(2500) }]
    install({ record: () => json({ ...row(1), content: JSON.stringify({ activities }) }) })
    const body = await (await parseRoute.POST(request())).json()
    expect(body.truncated).toBe(true)
    expect(body.messages[0].text).toHaveLength(2000)
  })

  it('refuses content far above the platform limit', async () => {
    install({ record: () => json({ ...row(1), content: 'z'.repeat(3 * 1024 * 1024) }) })
    const response = await parseRoute.POST(request())
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'transcript_too_large' })
  })

  it('maps upstream failures to fixed responses and never echoes the upstream body', async () => {
    const cases: Array<[number, number, string | undefined]> = [
      [403, 403, 'permission_needed'],
      [401, 403, 'permission_needed'],
      [404, 404, 'transcript_not_found'],
      [429, 429, 'throttled'],
      [500, 500, undefined],
    ]
    for (const [upstream, expected, code] of cases) {
      install({ record: () => json({ error: { message: UPSTREAM_MARKER } }, upstream) })
      const response = await parseRoute.POST(request())
      expect(response.status).toBe(expected)
      const text = await response.text()
      expect(text).not.toContain(UPSTREAM_MARKER)
      if (code) expect(JSON.parse(text).code).toBe(code)
    }
    expect(JSON.stringify(logged)).not.toContain(UPSTREAM_MARKER)
    expect(JSON.stringify(logged)).not.toContain(MARKER)
  })
})
