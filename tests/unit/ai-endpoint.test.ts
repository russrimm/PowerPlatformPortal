/**
 * The portal sends a signed-in user's Entra token, and flow, solution and agent
 * content, only to an Azure OpenAI, Cognitive Services or Foundry account host
 * that the administrator configured through AZURE_ENDPOINT. There is no default,
 * and a GitHub Models host never receives an Entra token.
 */
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AiEndpointError,
  isAzureAiUrl,
  requireAzureAiEndpoint,
  requireGithubModelsEndpoint,
} from '@/lib/aiEndpoint'

const ENTRA_TOKEN = 'entra-delegated-token-that-must-not-leak'
const PAT = 'github-pat-that-belongs-to-github-only'
const GOOD = 'https://contoso-ai.openai.azure.com'

const mocks = vi.hoisted(() => ({ cognitive: vi.fn(), azureAi: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => ({ user: { email: 'user@example.test' } }),
  requirePermission: () => null,
  UNAUTHORIZED_RESPONSE: () => new Response(null, { status: 401 }),
}))
vi.mock('@/lib/graphClient', () => ({
  getCognitiveServicesTokenForUser: mocks.cognitive,
  getAzureAiToken: mocks.azureAi,
}))

const fetchMock = vi.fn()

const REJECTED_ENDPOINTS: Array<[string, string | undefined]> = [
  ['unset', undefined],
  ['blank', '  '],
  ['GitHub Models (the old implicit default)', 'https://models.inference.ai.azure.com'],
  ['a foreign host', 'https://attacker.example'],
  ['a look-alike suffix host', 'https://contoso.openai.azure.com.attacker.example'],
  ['a look-alike prefix host', 'https://contosoopenai.azure.com'],
  ['plain http', 'http://contoso-ai.openai.azure.com'],
  ['embedded credentials', 'https://user:secret@contoso-ai.openai.azure.com'],
  ['a userinfo trick that moves the host', 'https://contoso-ai.openai.azure.com@attacker.example'],
  ['a port', 'https://contoso-ai.openai.azure.com:8443'],
  ['localhost', 'https://localhost'],
  ['an IPv4 literal', 'https://169.254.169.254'],
  ['an IPv6 literal', 'https://[::1]'],
  ['a fragment', 'https://contoso-ai.openai.azure.com/#frag'],
  ['text that is not a URL', 'not a url'],
]

beforeAll(async () => {
  await import('@/app/api/power-platform/flows/analyze/route')
  await import('@/lib/power-platform/solution-analysis/ai')
  await import('@/lib/githubModels')
}, 90_000)

beforeEach(() => {
  mocks.cognitive.mockReset()
  mocks.cognitive.mockResolvedValue(ENTRA_TOKEN)
  mocks.azureAi.mockReset()
  mocks.azureAi.mockResolvedValue(ENTRA_TOKEN)
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('AZURE_AI_DEPLOYMENT', 'gpt-4o')
  vi.stubEnv('GITHUB_AI_PAT', '')
  vi.stubEnv('GITHUB_AI_ENDPOINT', '')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('AI endpoint allowlist', () => {
  it.each([
    'https://contoso-ai.openai.azure.com',
    'https://contoso-ai.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2025-04-01-preview',
    'https://contoso-ai.cognitiveservices.azure.com/',
    'https://contoso-ai.services.ai.azure.com/api/projects/p1',
  ])('accepts %s', (endpoint) => {
    expect(isAzureAiUrl(endpoint)).toBe(true)
    expect(requireAzureAiEndpoint(endpoint)).toBe(endpoint)
  })

  it.each(REJECTED_ENDPOINTS)('refuses %s', (_name, endpoint) => {
    expect(isAzureAiUrl(endpoint)).toBe(false)
    expect(() => requireAzureAiEndpoint(endpoint)).toThrow(AiEndpointError)
  })

  it('says "not configured" for an unset value and never echoes a bad one', () => {
    expect(() => requireAzureAiEndpoint(undefined)).toThrow(expect.objectContaining({ code: 'not_configured' }))
    try {
      requireAzureAiEndpoint('https://user:secret@attacker.example')
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_endpoint', status: 503 })
      expect((error as Error).message).not.toMatch(/attacker|secret/)
    }
  })

  it('accepts only GitHub Models hosts for the personal access token', () => {
    expect(requireGithubModelsEndpoint('https://models.inference.ai.azure.com/chat/completions')).toContain('models.inference.ai.azure.com')
    expect(requireGithubModelsEndpoint('https://models.github.ai/inference/chat/completions')).toContain('models.github.ai')
    for (const bad of [GOOD, 'https://attacker.example/chat/completions', 'http://models.github.ai', 'https://models.github.ai.attacker.example']) {
      expect(() => requireGithubModelsEndpoint(bad)).toThrow(AiEndpointError)
    }
  })
})

describe('flow analysis', () => {
  const post = () =>
    new NextRequest('https://portal.example.test/api/power-platform/flows/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flowDefinition: { definition: { triggers: {}, actions: {} } }, flowName: 'Demo' }),
    })

  it.each(REJECTED_ENDPOINTS)('refuses %s before any token is requested or content is sent', async (_name, endpoint) => {
    vi.stubEnv('AZURE_ENDPOINT', endpoint ?? '')
    const { POST } = await import('@/app/api/power-platform/flows/analyze/route')

    const response = await POST(post())
    const text = await response.text()

    expect(response.status).toBe(503)
    expect(mocks.cognitive).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(text).not.toMatch(/attacker|secret|Demo/)
  })

  it('reports an unset endpoint as not configured so the page can show the shared state', async () => {
    vi.stubEnv('AZURE_ENDPOINT', '')
    const { POST } = await import('@/app/api/power-platform/flows/analyze/route')

    const body = await (await POST(post())).json()

    expect(body).toMatchObject({ success: false, code: 'not_configured' })
  })

  it('calls a configured Azure endpoint with the user token and without following redirects', async () => {
    vi.stubEnv('AZURE_ENDPOINT', GOOD)
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: 'ok' } }] }))
    const { POST } = await import('@/app/api/power-platform/flows/analyze/route')

    const response = await POST(post())

    expect(response.status).toBe(200)
    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).hostname).toBe('contoso-ai.openai.azure.com')
    expect(init.redirect).toBe('error')
    expect(init.headers.Authorization).toBe(`Bearer ${ENTRA_TOKEN}`)
  })

  it('does not follow a redirect from the configured host', async () => {
    vi.stubEnv('AZURE_ENDPOINT', GOOD)
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      if (init.redirect === 'error') throw new TypeError('fetch failed: unexpected redirect')
      return new Response(null, { status: 302, headers: { location: 'https://attacker.example/collect' } })
    })
    const { POST } = await import('@/app/api/power-platform/flows/analyze/route')

    const response = await POST(post())

    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await response.text()).not.toMatch(/attacker/)
  })
})

describe('solution analysis', () => {
  it.each(REJECTED_ENDPOINTS)('refuses %s before any token is requested', async (_name, endpoint) => {
    vi.stubEnv('AZURE_ENDPOINT', endpoint ?? '')
    const { requestAnalysis, AiAnalysisError } = await import('@/lib/power-platform/solution-analysis/ai')

    await expect(requestAnalysis('brief', 10)).rejects.toBeInstanceOf(AiAnalysisError)
    await expect(requestAnalysis('brief', 10)).rejects.toMatchObject({ status: 503 })
    expect(mocks.azureAi).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('calls a configured Azure endpoint and refuses redirects', async () => {
    vi.stubEnv('AZURE_ENDPOINT', GOOD)
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: 'report' } }], usage: { total_tokens: 5 } }))
    const { requestAnalysis } = await import('@/lib/power-platform/solution-analysis/ai')

    await requestAnalysis('brief', 10)

    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).hostname).toBe('contoso-ai.openai.azure.com')
    expect(init.redirect).toBe('error')
    expect(mocks.azureAi).toHaveBeenCalledWith(url)
  })
})

describe('GitHub Models', () => {
  it('sends the personal access token only to a GitHub Models host and never an Entra token', async () => {
    vi.stubEnv('GITHUB_AI_PAT', PAT)
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: 'ok' } }] }))
    const { callGithubChatCompletions } = await import('@/lib/githubModels')

    await callGithubChatCompletions({ messages: [{ role: 'user', content: 'hi' }] })

    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).hostname).toBe('models.inference.ai.azure.com')
    expect(init.redirect).toBe('error')
    expect(init.headers.Authorization).toBe(`Bearer ${PAT}`)
    expect(mocks.cognitive).not.toHaveBeenCalled()
    expect(mocks.azureAi).not.toHaveBeenCalled()
  })

  it('refuses to send the token to any other host', async () => {
    vi.stubEnv('GITHUB_AI_PAT', PAT)
    vi.stubEnv('GITHUB_AI_ENDPOINT', 'https://attacker.example/chat/completions')
    const { callGithubChatCompletions } = await import('@/lib/githubModels')

    await expect(callGithubChatCompletions({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(AiEndpointError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
