import 'server-only'
import type {
  AgentProfile,
  CitationAnalysis,
  Conversation,
  CreditEstimate,
  CreditLineItem,
  CrossReference,
  GroundednessAssessment,
  KnowledgeAnalysis,
  KnowledgeQuery,
  Message,
  Overview,
  RetrievedDoc,
  ToolAnalysis,
  ToolCall,
  ToolUsageRow,
  Turn,
} from './types'

const CITATION_RE = /\[(\d+)\]/g
const REFID_RE = /\bturn\d+doc\d+\b/gi
const TOOL_ERROR_RE = /error executing tool/i
const ERROR_LINE_RE = /Error executing tool:\s*(.+)/i
const HONEST_GAP_RE = /(does not mention|doesn'?t mention|not mention|couldn'?t find|could not find|no specific|does not (specify|contain)|isn'?t mentioned|i (don'?t|do not) have|not available in)/i
const INTERMEDIATE_RE = /^(let me|i'?ll|i will|one moment|searching|good question|great[!,. ]|sure[!,. ]|let'?s|on it|looking|checking|hold on)/i

const SUBSTANTIVE_MIN = 120
const BUILTIN_TOOLS = new Set([
  'knowledgesearch',
  'skill',
  'bash',
  'view',
  'grep',
  'create',
  'edit',
  'str_replace',
  'str_replace_editor',
  'python',
  'read_file',
  'write_file',
])

// Copilot Credit rates published on Microsoft Learn (heuristic reference).
const CREDIT_RATES = {
  generative_answer: 2,
  agent_action: 1,
  content_processing_page: 8,
}

function truncate(text: string, limit = 160): string {
  const cleaned = text.split(/\s+/).join(' ').trim()
  return cleaned.length <= limit ? cleaned : cleaned.slice(0, limit - 1) + '…'
}

function normalizeTitle(title?: string): string {
  if (!title) return ''
  return title
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function isKnowledgeSearch(tc: ToolCall): boolean {
  return (tc.name ?? '').toLowerCase() === 'knowledgesearch'
}

function toolFailed(tc: ToolCall): boolean {
  if ((tc.status ?? '').toLowerCase() === 'failed' || (tc.status ?? '').toLowerCase() === 'error') return true
  return !!tc.result && TOOL_ERROR_RE.test(tc.result)
}

function isEmbeddedFailure(tc: ToolCall): boolean {
  const explicit = (tc.status ?? '').toLowerCase()
  return explicit !== 'failed' && explicit !== 'error' && !!tc.result && TOOL_ERROR_RE.test(tc.result)
}

function extractErrorText(tc: ToolCall, limit = 180): string {
  if (!tc.result) return tc.status ?? 'failed'
  const m = tc.result.match(ERROR_LINE_RE)
  return truncate(m ? m[1] : tc.result, limit)
}

function looksIntermediate(text: string): boolean {
  const t = text.trim()
  if (!t) return true
  if (t.endsWith('...') && t.length < 200) return true
  return INTERMEDIATE_RE.test(t) && t.length < 200
}

function finalBotText(turn: Turn): string {
  for (let i = turn.botMessages.length - 1; i >= 0; i -= 1) {
    const t = turn.botMessages[i].text
    if (t.trim()) return t
  }
  return ''
}

function allToolCalls(convo: Conversation): ToolCall[] {
  const out: ToolCall[] = []
  for (const m of convo.messages) out.push(...m.toolCalls)
  return out
}

function allBotMessages(convo: Conversation): Message[] {
  return convo.messages.filter((m) => m.role === 'bot')
}

function siteRoot(url?: string): string | undefined {
  if (!url) return undefined
  const m = url.match(/(https?:\/\/[^/]+(?:\/sites\/[^/]+)?)/i)
  return m ? m[1] : undefined
}

function siteMatch(docUrl: string | undefined, sourceSite: string | undefined): boolean {
  if (!docUrl || !sourceSite) return false
  const dr = siteRoot(docUrl)?.toLowerCase()
  const sr = siteRoot(sourceSite)?.toLowerCase()
  if (dr && sr) return dr === sr
  return docUrl.toLowerCase().includes(sourceSite.toLowerCase())
}

// ── Overview ────────────────────────────────────────────────────────────────

export function buildOverview(convo: Conversation): Overview {
  const tools = allToolCalls(convo)
  const searches = tools.filter(isKnowledgeSearch)
  const bot = allBotMessages(convo)
  const user = convo.messages.filter((m) => m.role === 'user')
  const thoughts = convo.messages.flatMap((m) => m.thoughts)
  return {
    turnCount: convo.turns.length,
    userMessageCount: user.length,
    botMessageCount: bot.length,
    toolCallCount: tools.length,
    knowledgeSearchCount: searches.length,
    thoughtCount: thoughts.length,
    failedToolCount: tools.filter(toolFailed).length,
    hiddenFailureCount: tools.filter(isEmbeddedFailure).length,
    zeroResultSearchCount: searches.filter((t) => t.zeroResult).length,
  }
}

// ── Tools ───────────────────────────────────────────────────────────────────

export function analyzeTools(convo: Conversation): ToolAnalysis {
  const usage = new Map<string, ToolUsageRow>()
  const failures: ToolAnalysis['failures'] = []

  for (const turn of convo.turns) {
    for (const m of turn.botMessages) {
      for (const tc of m.toolCalls) {
        const name = tc.name ?? '(unnamed)'
        let row = usage.get(name)
        if (!row) {
          row = { name, count: 0, completed: 0, failed: 0, hiddenFailed: 0 }
          usage.set(name, row)
        }
        row.count += 1
        if (toolFailed(tc)) {
          row.failed += 1
          if (isEmbeddedFailure(tc)) row.hiddenFailed += 1
          failures.push({
            turnIndex: turn.index,
            name,
            embedded: isEmbeddedFailure(tc),
            error: extractErrorText(tc),
          })
        } else if ((tc.status ?? '').toLowerCase() === 'completed') {
          row.completed += 1
        }
      }
    }
  }

  return {
    usage: [...usage.values()].sort((a, b) => b.count - a.count),
    failures,
  }
}

// ── Knowledge ───────────────────────────────────────────────────────────────

export function analyzeKnowledge(convo: Conversation): KnowledgeAnalysis {
  const queries: KnowledgeQuery[] = []
  const distinct = new Map<string, RetrievedDoc>()

  for (const turn of convo.turns) {
    for (const m of turn.botMessages) {
      for (const tc of m.toolCalls) {
        if (!isKnowledgeSearch(tc)) continue
        const q = typeof tc.params.query === 'string' ? tc.params.query : '(no query)'
        queries.push({
          turnIndex: turn.index,
          query: q,
          resultCount: tc.resultCount ?? tc.retrievedDocs.length,
          zeroResult: tc.zeroResult,
          docs: tc.retrievedDocs,
        })
        for (const doc of tc.retrievedDocs) {
          const key = doc.referenceId ?? doc.title ?? doc.url ?? ''
          if (key && !distinct.has(key)) distinct.set(key, doc)
        }
      }
    }
  }

  const botRaw = allBotMessages(convo).map((m) => m.text).join(' ')
  const botNorm = allBotMessages(convo).map((m) => normalizeTitle(m.text)).join(' ')
  const citedReferenceIds = [...new Set([...botRaw.matchAll(REFID_RE)].map((m) => m[0].toLowerCase()))]

  const uncited: RetrievedDoc[] = []
  for (const doc of distinct.values()) {
    const norm = normalizeTitle(doc.title)
    const used = (norm && botNorm.includes(norm)) || (doc.referenceId && botRaw.includes(doc.referenceId))
    if (!used) uncited.push(doc)
  }

  return {
    queries,
    distinctDocs: [...distinct.values()],
    uncitedDocs: uncited,
    zeroResultQueries: queries.filter((q) => q.zeroResult).map((q) => q.query),
    citedReferenceIds,
  }
}

// ── Citations ───────────────────────────────────────────────────────────────

export function analyzeCitations(convo: Conversation): CitationAnalysis {
  let totalMarkers = 0
  for (const m of allBotMessages(convo)) {
    totalMarkers += [...m.text.matchAll(CITATION_RE)].length
  }

  const uncitedAnswers: CitationAnalysis['uncitedAnswers'] = []
  for (const turn of convo.turns) {
    if (!turn.userMessage) continue
    const final = finalBotText(turn)
    if (final.trim().length < SUBSTANTIVE_MIN || looksIntermediate(final)) continue
    const hasCitation = CITATION_RE.test(final)
    CITATION_RE.lastIndex = 0
    const ranSearch = turn.botMessages.some((m) => m.toolCalls.some(isKnowledgeSearch))
    if (!hasCitation && !ranSearch) {
      uncitedAnswers.push({ turnIndex: turn.index, excerpt: truncate(final, 140) })
    }
  }

  return {
    totalMarkers,
    uncitedAnswerCount: uncitedAnswers.length,
    uncitedAnswers,
  }
}

// ── Groundedness ────────────────────────────────────────────────────────────

export function assessGroundedness(convo: Conversation): GroundednessAssessment {
  let groundedAnswers = 0
  let ungroundedAnswers = 0
  const hallucinationRisk: GroundednessAssessment['hallucinationRisk'] = []
  const honestGaps: GroundednessAssessment['honestGaps'] = []

  for (const turn of convo.turns) {
    if (!turn.userMessage) continue
    const final = finalBotText(turn)
    if (!final.trim() || looksIntermediate(final)) continue

    const searches = turn.botMessages.flatMap((m) => m.toolCalls).filter(isKnowledgeSearch)
    const gotDocs = searches.some((tc) => tc.retrievedDocs.length > 0)
    const zeroResults = searches.length > 0 && searches.every((tc) => tc.zeroResult || tc.retrievedDocs.length === 0)
    const substantive = final.trim().length >= SUBSTANTIVE_MIN
    const excerpt = truncate(final, 160)

    if (HONEST_GAP_RE.test(final)) {
      honestGaps.push({ turnIndex: turn.index, excerpt })
      groundedAnswers += 1
      continue
    }
    if (zeroResults && substantive) {
      hallucinationRisk.push({ turnIndex: turn.index, excerpt })
      ungroundedAnswers += 1
      continue
    }
    if (gotDocs) {
      groundedAnswers += 1
    } else if (searches.length === 0 && substantive && !CITATION_RE.test(final)) {
      CITATION_RE.lastIndex = 0
      ungroundedAnswers += 1
    } else {
      CITATION_RE.lastIndex = 0
      groundedAnswers += 1
    }
    CITATION_RE.lastIndex = 0
  }

  return { groundedAnswers, ungroundedAnswers, hallucinationRisk, honestGaps }
}

// ── Cross-reference ─────────────────────────────────────────────────────────

export function crossReference(
  profile: AgentProfile | null,
  convo: Conversation | null,
  knowledge: KnowledgeAnalysis | null,
): CrossReference {
  const xref: CrossReference = {
    modelInUse: profile?.modelLabel ?? profile?.modelSeries,
    definedKnowledgeSources: [],
    contributingKnowledgeSources: [],
    unusedKnowledgeSources: [],
    toolsUsedNotDefined: [],
  }

  if (profile) {
    xref.definedKnowledgeSources = profile.knowledgeSources.map((k) => k.displayName)
    const retrievedUrls = knowledge?.distinctDocs.map((d) => d.url).filter(Boolean) as string[] ?? []
    const contributing: string[] = []
    for (const ks of profile.knowledgeSources) {
      if (ks.sourceSite && retrievedUrls.some((u) => siteMatch(u, ks.sourceSite))) {
        contributing.push(ks.displayName)
      }
    }
    xref.contributingKnowledgeSources = contributing
    xref.unusedKnowledgeSources = xref.definedKnowledgeSources.filter((s) => !contributing.includes(s))
  }

  if (convo) {
    const defined = new Set<string>()
    if (profile) {
      for (const tc of profile.toolComponents) {
        defined.add(tc.displayName.toLowerCase())
        defined.add(tc.kind.toLowerCase())
      }
    }
    const used = new Set<string>()
    for (const tc of allToolCalls(convo)) {
      if (tc.name) used.add(tc.name.toLowerCase())
    }
    xref.toolsUsedNotDefined = [...used].filter((n) => !BUILTIN_TOOLS.has(n) && !defined.has(n)).sort()
  }

  return xref
}

// ── Credit estimate ─────────────────────────────────────────────────────────

export function estimateCredits(profile: AgentProfile | null, convo: Conversation | null): CreditEstimate | null {
  if (!convo) return null
  const items: CreditLineItem[] = []

  for (const turn of convo.turns) {
    const calls = turn.botMessages.flatMap((m) => m.toolCalls)
    const searches = calls.filter(isKnowledgeSearch)
    const actions = calls.filter((tc) => !isKnowledgeSearch(tc) && !(tc.name ?? '').toLowerCase().includes('skill'))
    const skills = calls.filter((tc) => (tc.name ?? '').toLowerCase().includes('skill') || (tc.displayName ?? '').toLowerCase().startsWith('loaded skill'))

    searches.forEach(() => {
      items.push({
        turnIndex: turn.index,
        label: `Turn ${turn.index}: knowledge search`,
        kind: 'generative_answer',
        credits: CREDIT_RATES.generative_answer,
      })
    })
    for (const a of actions) {
      items.push({
        turnIndex: turn.index,
        label: `Turn ${turn.index}: ${a.displayName ?? a.name ?? 'action'}`,
        kind: 'agent_action',
        credits: CREDIT_RATES.agent_action,
      })
    }
    for (const s of skills) {
      const disp = (s.displayName ?? '').toLowerCase()
      const isDocSkill = ['docx', 'document', 'pdf', 'spreadsheet', 'xlsx', 'image', 'analyz'].some((k) => disp.includes(k))
      if (isDocSkill) {
        items.push({
          turnIndex: turn.index,
          label: `Turn ${turn.index}: document content processing`,
          kind: 'content_processing',
          credits: CREDIT_RATES.content_processing_page,
        })
      } else {
        items.push({
          turnIndex: turn.index,
          label: `Turn ${turn.index}: ${s.displayName ?? s.name ?? 'skill'}`,
          kind: 'agent_action',
          credits: CREDIT_RATES.agent_action,
        })
      }
    }

    const final = finalBotText(turn)
    const substantive = !!turn.userMessage && final.trim().length >= SUBSTANTIVE_MIN && !looksIntermediate(final)
    if (substantive && searches.length === 0) {
      items.push({
        turnIndex: turn.index,
        label: `Turn ${turn.index}: generated answer`,
        kind: 'generative_answer',
        credits: CREDIT_RATES.generative_answer,
      })
    }
  }

  const byKind: Record<string, number> = {}
  for (const it of items) byKind[it.kind] = Math.round(((byKind[it.kind] ?? 0) + it.credits) * 100) / 100
  const totalCredits = Math.round(items.reduce((s, it) => s + it.credits, 0) * 100) / 100

  const notes = [
    'Heuristic estimate — actual Copilot Credit consumption depends on tenant configuration and Microsoft\'s current billing model.',
    `Feature rates: generative answer ${CREDIT_RATES.generative_answer}, agent action ${CREDIT_RATES.agent_action}, content processing ${CREDIT_RATES.content_processing_page}/page.`,
    'Billing model: https://learn.microsoft.com/microsoft-copilot-studio/requirements-messages-management',
  ]
  if (profile?.modelLabel) notes.unshift(`Agent model: ${profile.modelLabel}.`)

  return { lineItems: items, totalCredits, byKind, notes }
}

export { finalBotText, looksIntermediate, allToolCalls, allBotMessages, truncate }
