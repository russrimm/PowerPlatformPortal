import { isReasoningModel } from '@/lib/aiUtils'
import { requireGithubModelsEndpoint } from '@/lib/aiEndpoint'

export type GithubChatMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type GithubChatOptions = {
  messages: GithubChatMessage[]
  model?: string
  temperature?: number
  topP?: number
  maxTokens?: number
  timeoutMs?: number
}

const DEFAULT_ENDPOINT = 'https://models.inference.ai.azure.com/chat/completions'
const DEFAULT_MODEL = 'gpt-4o-mini'

export function getGithubModelsConfig() {
  return {
    endpoint: process.env.GITHUB_AI_ENDPOINT || DEFAULT_ENDPOINT,
    model: process.env.GITHUB_AI_MODEL || DEFAULT_MODEL,
    token: process.env.GITHUB_AI_PAT
  }
}

export async function callGithubChatCompletions(options: GithubChatOptions) {
  const { endpoint, model: defaultModel, token } = getGithubModelsConfig()
  if (!token) {
    throw new Error('GitHub Models token missing. Set GITHUB_AI_PAT.')
  }
  // The personal access token is only ever sent to a GitHub Models host, never elsewhere.
  const target = requireGithubModelsEndpoint(endpoint)

  const model = options.model || defaultModel
  const payload: Record<string, unknown> = {
    model,
    messages: options.messages,
    max_completion_tokens: options.maxTokens ?? 800
  }

  if (options.temperature !== undefined && !isReasoningModel(model)) payload.temperature = options.temperature
  if (options.topP !== undefined && !isReasoningModel(model)) payload.top_p = options.topP

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs ?? 30000)

  let response: Response
  try {
    response = await fetch(target, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
  } finally {
    clearTimeout(timeoutId)
  }

  const text = await response.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }

  if (!response.ok) {
    const details = data?.error?.message || data?.message || text || response.statusText
    throw new Error(`GitHub Models request failed (${response.status}): ${details}`)
  }

  return {
    data,
    content: data?.choices?.[0]?.message?.content || ''
  }
}
