import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn(), token: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  hasPermissionForSession: () => true,
  requireCsrf: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  FORBIDDEN_RESPONSE: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  reauthRequiredResponse: () => Response.json({ error: 'reauth_required' }, { status: 401 }),
  createErrorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dataverseDelegated', () => ({ getUserDataverseToken: mocks.token }))

import { GET } from '@/app/api/power-platform/copilot-studio/agents/[botId]/upgrade-readiness/route'
import { classifyHarnessForUpgrade } from '@/lib/copilot-studio/harnessUpgrade'
import { assessUpgradeReadiness, isUpgradeReadinessPayload } from '@/lib/copilot-studio/harnessUpgradeReadiness'
import { summarizeUpgradeSources, type UpgradeSourceComponent } from '@/lib/copilot-studio/harnessUpgradeSources'

const BOT = '00000000-0000-4000-8000-0000000000b1'
const ORG = 'https://fabrikam-dev.crm.dynamics.com'

const components: UpgradeSourceComponent[] = [
  { componenttype: 15, name: 'Agent', data: 'kind: GptComponentMetadata\ninstructions: Help Fabrikam customers with orders.\nconversationStarters:\n  - title: Order status\n    text: Where is my order?\n' },
  { componenttype: 9, name: 'Refund request', schemaname: 'fab_agent.topic.RefundRequest', data: 'kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRecognizedIntent\n  actions:\n    - kind: SetVariable\n      value: =Now()\n    - kind: SendActivity\n      activity:\n        attachments:\n          - kind: AdaptiveCardTemplate\n            content: AdaptiveCard\n' },
  { componenttype: 9, name: 'Conversation Start', schemaname: 'fab_agent.topic.ConversationStart', data: 'kind: AdaptiveDialog\nbeginDialog:\n  kind: OnConversationStart\n' },
  { componenttype: 9, name: 'Look up order', data: 'kind: TaskDialog\naction:\n  kind: InvokeConnectorTaskAction\n' },
  { componenttype: 9, name: 'Billing specialist', data: 'kind: AgentDialog\n' },
  { componenttype: 16, name: 'Product manuals', data: 'kind: KnowledgeSourceConfiguration\nsource:\n  kind: AzureAISearchSource\n' },
  { componenttype: 14, name: 'policy.pdf' },
]

describe('harness upgrade eligibility', () => {
  it('offers the upgrade only for an agent the portal can place on the standard harness', () => {
    expect(classifyHarnessForUpgrade({ harness: 'Standard', harnessDerived: false }).canUpgrade).toBe(true)
    expect(classifyHarnessForUpgrade({ isCLIAgent: false }).canUpgrade).toBe(true)
    expect(classifyHarnessForUpgrade({ harness: 'Microsoft Copilot', harnessDerived: false })).toMatchObject({ canUpgrade: false, status: 'already-copilot-harness' })
    expect(classifyHarnessForUpgrade({ harness: 'Copilot Chat', harnessDerived: false }).status).toBe('copilot-chat-harness')
    expect(classifyHarnessForUpgrade({})).toMatchObject({ canUpgrade: false, status: 'unknown-harness' })
  })
})

describe('upgrade readiness estimate', () => {
  it('counts what the components hold and never returns definitions', () => {
    const summary = summarizeUpgradeSources(components)

    expect(summary).toMatchObject({
      componentsRead: 7,
      instructions: { present: true },
      suggestedPrompts: 1,
      tools: { total: 1, connector: 1 },
      customTopics: { count: 1, names: ['Refund request'] },
      knowledge: { total: 1, azureAiSearch: 1, fileAttachments: 1 },
      powerFx: { topics: 1 },
      childAgents: { count: 1 },
      adaptiveCards: { topics: 1 },
    })
    expect(JSON.stringify(summary)).not.toContain('Help Fabrikam customers')
    expect(isUpgradeReadinessPayload({ summary, readAt: new Date().toISOString() })).toBe(true)
    expect(isUpgradeReadinessPayload({ summary: { componentsRead: 'many' }, readAt: 'x' })).toBe(false)
  })

  it('sorts items into carries over, needs attention and not migrated, and flags a blocker', () => {
    const assessment = assessUpgradeReadiness(summarizeUpgradeSources(components))
    const bucketOf = (id: string) => assessment.items.find(item => item.id === id)?.bucket

    expect(assessment.basis).toBe('components')
    expect(bucketOf('instructions')).toBe('carries-over')
    expect(bucketOf('tools')).toBe('carries-over')
    expect(bucketOf('custom-topics')).toBe('needs-attention')
    expect(bucketOf('knowledge')).toBe('not-migrated')
    expect(bucketOf('azure-ai-search')).toBe('not-migrated')
    expect(bucketOf('power-fx')).toBe('not-migrated')
    expect(bucketOf('child-agents')).toBe('not-migrated')
    expect(assessment.items.find(item => item.id === 'adaptive-cards')?.blocking).toBe(true)
  })

  it('claims nothing when the components could not be read', () => {
    const assessment = assessUpgradeReadiness(null, { distinctConnectors: 3 })

    expect(assessment.basis).toBe('inventory-only')
    expect(assessment.unread).toEqual(expect.arrayContaining(['Custom topics', 'Knowledge sources']))
    expect(assessment.notDetected).toEqual([])
    expect(assessment.items.map(item => item.id)).toEqual(['tools'])
  })
})

describe('upgrade readiness route', () => {
  beforeEach(() => {
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'user.a@example.test' } })
    mocks.token.mockResolvedValue('test-dataverse-token')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const call = (botId = BOT, instanceUrl = ORG) => GET(
    new Request(`http://localhost/api/power-platform/copilot-studio/agents/${botId}/upgrade-readiness?instanceUrl=${encodeURIComponent(instanceUrl)}`),
    { params: Promise.resolve({ botId }) },
  )

  it('reads the agent components read-only and answers with counts only', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(decodeURIComponent(String(input)))
      expect(init?.method ?? 'GET').toBe('GET')
      return Response.json({ value: components })
    }))

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain(`${ORG}/api/data/v9.2/botcomponents`)
    expect(urls[0]).toContain(`_parentbotid_value eq ${BOT}`)
    expect(body.summary.customTopics.count).toBe(1)
    expect(JSON.stringify(body)).not.toContain('Help Fabrikam customers')
  })

  it('answers a missing role with a fixed sentence and no upstream text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: 'Principal user alex@contoso.example lacks prvRead' } }, { status: 403 })))

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(body).toMatchObject({ code: 'dataverse_role_required', requiredRole: 'Bot Author' })
    expect(JSON.stringify(body)).not.toMatch(/alex@|prvRead/)
  })

  it('rejects an agent ID or organization that is not valid before a token is acquired', async () => {
    mocks.token.mockClear()
    expect((await call('not-a-guid')).status).toBe(400)
    expect((await call(BOT, 'https://evil.example.test')).status).toBe(400)
    expect(mocks.token).not.toHaveBeenCalled()
  })
})
