import 'server-only'
import { getAzureAiToken } from '../../graphClient'
import { AiEndpointError, requireAzureAiEndpoint } from '@/lib/aiEndpoint'
import { sleep } from '@/lib/graphFetch'
import { runBeforeDeadline } from './deadline'

/**
 * Azure OpenAI client for solution analysis.
 *
 * Extracted from the analyze route, which called an undefined
 * `getAzureAIToken()` (note the casing) behind a `// @ts-nocheck` pragma. That
 * threw a `ReferenceError` on every request, was swallowed by the surrounding
 * try/catch, and surfaced as a generic authentication failure. The real helper
 * is `getAzureAiToken(dataPlaneUrl)`, which picks the correct delegated
 * audience for the URL being called.
 */

const SYSTEM_PROMPT =
  'You are an expert Power Platform Solution Architect. You review exported solutions for security, performance, maintainability, and ALM readiness, and you ground every statement in the evidence you are given.'

/** Retries for transient network and throttling failures. */
const MAX_ATTEMPTS = 3
const BASE_RETRY_DELAY_MS = 2_000

/** Report ceiling. The previous 2,000-token cap truncated the report mid-section. */
const MAX_OUTPUT_TOKENS = 8_000

const RETRYABLE_ERROR_CODES = new Set([
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'AbortError',
  'TimeoutError',
])

export interface AiAnalysisResult {
  analysis: string
  tokensUsed: number
  model: string
}

export class AiAnalysisError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'AiAnalysisError'
  }
}

/** An unset or unsafe endpoint becomes a 503 with a fixed message, before any token is requested. */
function assertConfiguredEndpoint(endpoint: string): string {
  try {
    return requireAzureAiEndpoint(endpoint)
  } catch (error) {
    if (error instanceof AiEndpointError) throw new AiAnalysisError(error.message, error.status)
    throw error
  }
}

function requireConfiguredEndpoint(): string {
  return assertConfiguredEndpoint(process.env.AZURE_ENDPOINT ?? '')
}

interface ResolvedEndpoint {
  url: string
  model: string
  /** The Responses API has a different request and response shape. */
  usesResponsesApi: boolean
}

/**
 * Resolves the configured endpoint into a concrete data-plane URL.
 *
 * `AZURE_ENDPOINT` is set to a bare account host in some environments and a
 * fully-qualified inference path in others, so both are accepted.
 */
export function resolveEndpoint(
  endpoint: string = requireConfiguredEndpoint(),
  model = process.env.AZURE_AI_DEPLOYMENT ?? 'grok-4-fast-reasoning',
): ResolvedEndpoint {
  // Whatever is passed in must be an Azure AI account host too: the delegated
  // token is attached to the URL resolved from it. No default exists.
  const trimmed = assertConfiguredEndpoint(endpoint).replace(/\/$/, '')
  const apiVersion = trimmed.includes('api-version=')
    ? (trimmed.split('api-version=')[1]?.split('&')[0] ?? '2025-04-01-preview')
    : null

  // Already a full inference URL — use it as configured.
  if (trimmed.includes('/chat/completions') || trimmed.includes('/openai/responses')) {
    return { url: trimmed, model, usesResponsesApi: trimmed.includes('/openai/responses') }
  }

  const base = trimmed.split('?')[0]

  // Azure AI Foundry serves the model inference API under /models.
  if (base.includes('services.ai.azure.com')) {
    const root = base.replace(/\/models(\/chat\/completions)?$/, '')
    return {
      url: `${root}/models/chat/completions?api-version=${apiVersion ?? '2024-05-01-preview'}`,
      model,
      usesResponsesApi: false,
    }
  }

  if (base.includes('cognitiveservices.azure.com')) {
    return {
      url: `${base}/openai/responses?api-version=${apiVersion ?? '2025-04-01-preview'}`,
      model,
      usesResponsesApi: true,
    }
  }

  if (base.includes('openai.azure.com')) {
    return {
      url: `${base}/openai/deployments/${model}/chat/completions?api-version=${apiVersion ?? '2025-04-01-preview'}`,
      model,
      usesResponsesApi: false,
    }
  }

  return { url: `${base}/chat/completions`, model, usesResponsesApi: false }
}

function buildRequestBody(brief: string, endpoint: ResolvedEndpoint): Record<string, unknown> {
  if (endpoint.usesResponsesApi) {
    return {
      model: endpoint.model,
      input: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: brief },
      ],
      max_output_tokens: MAX_OUTPUT_TOKENS,
    }
  }

  return {
    model: endpoint.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: brief },
    ],
    temperature: 0.3,
    top_p: 0.9,
    max_completion_tokens: MAX_OUTPUT_TOKENS,
    stream: false,
  }
}

/** Extracts text from a Responses API payload. */
function readResponsesText(data: Record<string, unknown>): string | null {
  if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text

  const output = data.output
  if (!Array.isArray(output)) return null

  const parts: string[] = []
  for (const item of output) {
    const content = (item as Record<string, unknown> | null)?.content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      const record = part as Record<string, unknown> | null
      if (record?.type === 'output_text' && typeof record.text === 'string') parts.push(record.text)
    }
  }

  const merged = parts.join('\n').trim()
  return merged.length > 0 ? merged : null
}

/** Extracts text from a Chat Completions payload. */
function readChatText(data: Record<string, unknown>): string | null {
  const choices = data.choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0] as Record<string, unknown>
  const message = first.message as Record<string, unknown> | undefined
  if (typeof message?.content === 'string' && message.content.trim()) return message.content
  if (typeof first.text === 'string' && first.text.trim()) return first.text
  return null
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const cause = (error as { cause?: { code?: string } }).cause
  const code = cause?.code ?? (error as { code?: string }).code ?? error.name
  return RETRYABLE_ERROR_CODES.has(code ?? '')
}

/**
 * Scales the request timeout with brief size.
 *
 * Timeout tracks the prompt actually sent, not the archive size — a 300 MB
 * solution with three findings is a small request.
 */
function timeoutForBrief(briefTokens: number): number {
  const base = 90_000
  const perThousandTokens = 6_000
  return Math.min(base + Math.ceil(briefTokens / 1_000) * perThousandTokens, 600_000)
}

/**
 * Sends the brief to Azure OpenAI and returns the markdown report.
 *
 * @param brief Prompt brief from {@link import('./brief').buildAnalysisBrief}.
 * @param briefTokens Approximate token count, used to size the timeout.
 * @param deadline Optional absolute deadline shared across token acquisition, attempts and body reads.
 * @throws {AiAnalysisError} With an HTTP status suitable for the client.
 */
export async function requestAnalysis(brief: string, briefTokens: number, deadline?: number): Promise<AiAnalysisResult> {
  if (deadline !== undefined) {
    return runBeforeDeadline(
      deadline,
      new AiAnalysisError('The AI summary reached the analysis time limit. The deterministic findings below are still complete.', 504),
      (signal) => requestAnalysisWithinBudget(brief, briefTokens, signal),
    )
  }
  return requestAnalysisWithinBudget(brief, briefTokens)
}

async function requestAnalysisWithinBudget(
  brief: string,
  briefTokens: number,
  signal?: AbortSignal,
): Promise<AiAnalysisResult> {
  const endpoint = resolveEndpoint()
  const timeout = timeoutForBrief(briefTokens)

  // Acquired per call so the delegated token reflects the signed-in user. The
  // resolved URL is checked again first, so the token only ever goes to an Azure AI host.
  assertConfiguredEndpoint(endpoint.url)
  const token = await getAzureAiToken(endpoint.url)
  signal?.throwIfAborted()
  const body = JSON.stringify(buildRequestBody(brief, endpoint))

  let response: Response | null = null
  let lastError: unknown = null

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      const delay = BASE_RETRY_DELAY_MS * 2 ** attempt * (0.5 + Math.random() * 0.5)
      await sleep(delay, signal)
    }

    signal?.throwIfAborted()
    try {
      response = await fetch(endpoint.url, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      })
      lastError = null
      break
    } catch (error) {
      signal?.throwIfAborted()
      lastError = error
      if (!isRetryable(error) || attempt === MAX_ATTEMPTS - 1) break
    }
  }

  signal?.throwIfAborted()
  if (!response) {
    const name = lastError instanceof Error ? lastError.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AiAnalysisError(
        `AI analysis timed out after ${Math.round(timeout / 1000)} seconds. The deterministic findings below are still complete.`,
        504,
      )
    }
    const detail = lastError instanceof Error ? lastError.message : 'unknown error'
    throw new AiAnalysisError(`Could not reach the AI service: ${detail}`, 502)
  }

  if (!response.ok) {
    const errorText = await response.text()
    let detail = errorText || response.statusText
    try {
      const parsed = JSON.parse(errorText) as { error?: { message?: string; code?: string } }
      detail = parsed.error?.message ?? parsed.error?.code ?? detail
    } catch {
      /* non-JSON error body — use the raw text */
    }

    if (response.status === 404) {
      throw new AiAnalysisError(
        `The AI deployment was not found. Check AZURE_ENDPOINT and AZURE_AI_DEPLOYMENT (model "${endpoint.model}"). Detail: ${detail}`,
        502,
      )
    }

    if (response.status === 401 || response.status === 403) {
      throw new AiAnalysisError(
        `The signed-in user is not authorized to call the configured Azure OpenAI endpoint. Grant the Cognitive Services OpenAI User role on that resource. Detail: ${detail}`,
        403,
      )
    }

    if (response.status === 429) {
      throw new AiAnalysisError(`The AI service is throttling requests. Try again shortly. Detail: ${detail}`, 429)
    }

    throw new AiAnalysisError(`AI analysis failed (HTTP ${response.status}): ${detail}`, 502)
  }

  const data = (await response.json()) as Record<string, unknown>
  const analysis = endpoint.usesResponsesApi ? readResponsesText(data) : readChatText(data)

  if (!analysis) {
    throw new AiAnalysisError('The AI service returned an empty analysis.', 502)
  }

  const usage = data.usage as Record<string, unknown> | undefined
  const tokensUsed =
    typeof usage?.total_tokens === 'number'
      ? usage.total_tokens
      : typeof usage?.total_token_count === 'number'
        ? usage.total_token_count
        : 0

  return { analysis, tokensUsed, model: endpoint.model }
}
