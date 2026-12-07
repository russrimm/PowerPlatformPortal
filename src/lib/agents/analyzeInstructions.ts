import { NextRequest, NextResponse } from 'next/server'
import { getCognitiveServicesTokenForUser } from '@/lib/graphClient'
import { assertAzureAiUrl, requireAzureAiEndpoint } from '@/lib/aiEndpoint'
import { callGithubChatCompletions } from '@/lib/githubModels'

/**
 * Shared implementation for reviewing an agent's system instructions/prompt
 * against LLM prompting best practices. Used by every "analyze instructions"
 * route regardless of which agent platform the instructions came from
 * (Copilot Studio, Azure AI Foundry, Microsoft 365 declarative agents, etc.).
 * Uses Azure OpenAI when configured, with a fallback to GitHub Models.
 */

export type Improvement = {
  title: string
  detail: string
  category?: string
  severity?: 'low' | 'medium' | 'high'
}

export type InstructionAnalysis = {
  verdict: 'meets-best-practices' | 'minor-improvements' | 'significant-improvements'
  summary: string
  strengths: string[]
  improvements: Improvement[]
  rewrite?: string
}

const MAX_INSTRUCTION_CHARS = 30000

const SYSTEM_PROMPT = `You are a senior prompt engineer reviewing system instructions for an AI agent (a custom GPT-style assistant grounded in the user's data and tools). This may be a Microsoft Copilot Studio agent, an Azure AI Foundry agent, a Microsoft 365 declarative agent, or a similar system-prompt-driven assistant.

Evaluate the supplied instructions against established LLM prompting best practices, including:
- Clear role and persona definition
- Explicit task / goal description and intended audience
- Scope boundaries and out-of-scope handling
- Tone, style, and formatting expectations
- Use of structured guidance (steps, sections, examples) where helpful
- Safety, refusal, escalation, and grounding behavior
- Avoidance of contradictions, dead-weight phrasing, leaked secrets, and PII
- Appropriate length (specific enough to steer the model, not so verbose that it dilutes priority)
- Clarity for both the LLM and a human reviewer

Be honest: if the prompt already follows best practices, say so directly and do NOT invent improvements. If the prompt is weak, list the highest-impact fixes first.

Respond ONLY with valid JSON matching this exact schema:
{
  "verdict": "meets-best-practices" | "minor-improvements" | "significant-improvements",
  "summary": "2-3 sentence plain-language assessment",
  "strengths": ["short bullet", ...],
  "improvements": [
    {
      "title": "short actionable title",
      "detail": "1-3 sentence explanation of what to change and why",
      "category": "clarity | scope | tone | safety | structure | grounding | length | other",
      "severity": "low" | "medium" | "high"
    }
  ],
  "rewrite": "optional improved version of the full instructions (omit if verdict is meets-best-practices or if no rewrite is warranted)"
}

If the instructions meet best practices, return an empty improvements array. Never wrap the JSON in markdown.`

function buildUserPrompt(args: { instructions: string; agentName?: string; modelName?: string; fieldLabel?: string }): string {
  const lines: string[] = []
  if (args.agentName) lines.push(`Agent name: ${args.agentName}`)
  if (args.modelName) lines.push(`Connected model: ${args.modelName}`)
  if (args.fieldLabel) lines.push(`Field: ${args.fieldLabel}`)
  lines.push('')
  lines.push('Instructions to review:')
  lines.push('---')
  lines.push(args.instructions)
  lines.push('---')
  return lines.join('\n')
}

/**
 * Validates the model's JSON. A reply without a recognized verdict and a summary
 * is not an analysis, and defaulting those fields would present an invented
 * "minor improvements" review as if the model had produced it.
 */
function coerceAnalysis(raw: unknown): InstructionAnalysis | null {
  const obj = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {}
  const verdict = obj.verdict
  if (verdict !== 'meets-best-practices' && verdict !== 'minor-improvements' && verdict !== 'significant-improvements') {
    return null
  }
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
  if (!summary) return null
  const strengths = Array.isArray(obj.strengths) ? obj.strengths.filter((s): s is string => typeof s === 'string') : []
  const improvementsArr: unknown[] = Array.isArray(obj.improvements) ? obj.improvements : []
  const improvements: Improvement[] = []
  for (const item of improvementsArr) {
    if (!item || typeof item !== 'object') continue
    const i = item as Record<string, unknown>
    const title = typeof i.title === 'string' ? i.title : ''
    const detail = typeof i.detail === 'string' ? i.detail : ''
    if (!title && !detail) continue
    improvements.push({
      title: title || 'Suggestion',
      detail: detail || '',
      category: typeof i.category === 'string' ? i.category : undefined,
      severity: (i.severity === 'low' || i.severity === 'medium' || i.severity === 'high') ? i.severity : undefined,
    })
  }
  const rewrite = typeof obj.rewrite === 'string' && obj.rewrite.trim().length > 0 ? obj.rewrite : undefined
  return { verdict, summary, strengths, improvements, rewrite }
}

function parseJsonLoose(text: string): unknown {
  if (!text) return null
  const trimmed = text.trim()
  try { return JSON.parse(trimmed) } catch { /* fall through */ }
  // Strip markdown fences if the model added them
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) {
    try { return JSON.parse(fenced[1].trim()) } catch { /* fall through */ }
  }
  // Last resort: extract the first {...} block
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try { return JSON.parse(trimmed.slice(start, end + 1)) } catch { /* fall through */ }
  }
  return null
}

async function callAzureOpenAI(userPrompt: string): Promise<{ content: string; model: string } | null> {
  const deployment = process.env.AZURE_AI_DEPLOYMENT
  if (!process.env.AZURE_ENDPOINT || !deployment) return null

  // Checked before the Entra token is requested; an unsafe endpoint falls back like an unset one.
  let endpoint: string
  try {
    endpoint = requireAzureAiEndpoint()
  } catch {
    console.warn('[analyze-instructions] AZURE_ENDPOINT is not an Azure AI account URL; the Azure backend was skipped.')
    return null
  }

  let token: string
  try {
    token = await getCognitiveServicesTokenForUser()
  } catch (err) {
    console.warn('[analyze-instructions] Cognitive Services token unavailable, falling back:', (err as Error)?.message)
    return null
  }

  const isCognitiveServices = endpoint.includes('cognitiveservices.azure.com')
  const baseUrl = endpoint.replace(/\/$/, '').split('?')[0]
  const apiVersion = endpoint.includes('api-version=')
    ? endpoint.split('api-version=')[1].split('&')[0]
    : '2025-04-01-preview'

  let url: string
  if (endpoint.includes('/chat/completions') || endpoint.includes('/openai/responses')) {
    url = endpoint
  } else if (isCognitiveServices) {
    url = `${baseUrl}/openai/responses?api-version=${apiVersion}`
  } else if (endpoint.includes('openai.azure.com')) {
    url = `${baseUrl}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`
  } else {
    url = `${endpoint}/chat/completions`
  }

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt },
  ]

  const payload: Record<string, unknown> = isCognitiveServices
    ? {
        input: messages,
        model: deployment,
        max_output_tokens: 1400,
        response_format: { type: 'json_object' },
      }
    : {
        messages,
        model: deployment,
        max_completion_tokens: 1400,
        response_format: { type: 'json_object' },
      }

  const res = await fetch(assertAzureAiUrl(url), {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    console.warn('[analyze-instructions] Azure OpenAI request failed:', res.status, txt.slice(0, 300))
    return null
  }

  const data = await res.json().catch(() => null) as Record<string, unknown> | null
  if (!data) return null

  // chat/completions shape
  let content = ''
  const choices = data.choices as Array<Record<string, unknown>> | undefined
  if (choices?.[0]) {
    const msg = choices[0].message as Record<string, unknown> | undefined
    if (msg && typeof msg.content === 'string') content = msg.content
  }
  // /openai/responses shape
  if (!content && typeof data.output_text === 'string') content = data.output_text as string
  if (!content && Array.isArray(data.output)) {
    const parts: string[] = []
    for (const o of data.output as Array<Record<string, unknown>>) {
      const items = (o?.content as Array<Record<string, unknown>>) ?? []
      for (const it of items) {
        if (typeof it?.text === 'string') parts.push(it.text)
      }
    }
    content = parts.join('\n')
  }

  if (!content) return null
  return { content, model: `azure:${deployment}` }
}

async function callGithubFallback(userPrompt: string): Promise<{ content: string; model: string } | null> {
  try {
    const result = await callGithubChatCompletions({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      maxTokens: 1400,
      temperature: 0.2,
    })
    if (!result?.content) return null
    return { content: result.content, model: 'github-models' }
  } catch (err) {
    console.warn('[analyze-instructions] GitHub Models fallback failed:', (err as Error)?.message)
    return null
  }
}

/**
 * Handles the POST body for an instruction-analysis request. Callers must
 * already have verified authentication/authorization before invoking this.
 *
 * Body: { instructions: string, agentName?: string, modelName?: string, fieldLabel?: string }
 * Response: { analysis: InstructionAnalysis, model: string }
 */
export async function handleAnalyzeInstructions(request: NextRequest): Promise<NextResponse> {
  let body: { instructions?: unknown; agentName?: unknown; modelName?: unknown; fieldLabel?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : ''
  if (!instructions) {
    return NextResponse.json({ error: 'instructions (string) is required' }, { status: 400 })
  }
  if (instructions.length > MAX_INSTRUCTION_CHARS) {
    return NextResponse.json({ error: `instructions too long (max ${MAX_INSTRUCTION_CHARS} chars)` }, { status: 413 })
  }

  const userPrompt = buildUserPrompt({
    instructions,
    agentName: typeof body.agentName === 'string' ? body.agentName : undefined,
    modelName: typeof body.modelName === 'string' ? body.modelName : undefined,
    fieldLabel: typeof body.fieldLabel === 'string' ? body.fieldLabel : undefined,
  })

  const result = (await callAzureOpenAI(userPrompt)) ?? (await callGithubFallback(userPrompt))
  if (!result) {
    return NextResponse.json(
      { error: 'No AI backend is configured. Set AZURE_ENDPOINT + AZURE_AI_DEPLOYMENT (with cognitive-services credentials) or GITHUB_AI_PAT.' },
      { status: 503 },
    )
  }

  const parsed = parseJsonLoose(result.content)
  if (!parsed) {
    return NextResponse.json(
      { error: 'AI returned an unparseable response', model: result.model },
      { status: 502 },
    )
  }

  const analysis = coerceAnalysis(parsed)
  if (!analysis) {
    return NextResponse.json(
      { error: 'AI returned an incomplete analysis. Try again.', model: result.model },
      { status: 502 },
    )
  }
  return NextResponse.json({ analysis, model: result.model })
}
