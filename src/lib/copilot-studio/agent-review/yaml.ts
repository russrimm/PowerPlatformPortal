// YAML helpers for reading Copilot Studio bot component definitions.
//
// Ported from the Copilot Agent Kit agent-review-pipeline
// (src/parser/yamlUtils.ts). See ./NOTICE.

import 'server-only'
// `yaml` rather than `js-yaml`: every js-yaml 4.x release below 4.3.1 carries a
// high-severity merge/omap CPU-exhaustion advisory, and 4.3.1 itself is not
// carried by the internal npm feed (see "Dependency policy" in the README).
import { parse as parseYaml } from 'yaml'

/**
 * Components come from an uploaded ZIP, so cap what we hand to the YAML parser.
 * Alias expansion in a hostile document can otherwise blow up memory.
 */
const MAX_YAML_BYTES = 2 * 1024 * 1024

/**
 * Normalize indentation and quote keys that start with a YAML indicator so that
 * hand-edited or tool-generated component YAML still parses.
 */
export function preprocessYaml(content: string): string {
  if (!content || content.trim() === '') return content

  const processed: string[] = []
  let previousIndent = 0

  for (const line of content.split('\n')) {
    let processedLine = line.replace(/\t/g, '  ')

    if (processedLine.trim() === '') {
      processed.push(processedLine)
      continue
    }

    const leadingSpaces = processedLine.match(/^\s*/)?.[0].length ?? 0
    let spaceCount = leadingSpaces

    if (spaceCount % 2 !== 0) spaceCount = Math.floor(spaceCount / 2) * 2
    if (spaceCount > previousIndent + 4) spaceCount = previousIndent + 2
    previousIndent = spaceCount

    const trimmedLine = processedLine.trim()
    const colonIndex = trimmedLine.indexOf(':')
    const indent = ' '.repeat(spaceCount)

    if (colonIndex > 0) {
      const key = trimmedLine.substring(0, colonIndex)
      const valueAndRest = trimmedLine.substring(colonIndex)
      processedLine =
        /^[@&*!|>%]/.test(key) && !/^['"]/.test(key)
          ? `${indent}'${key}'${valueAndRest}`
          : `${indent}${key}${valueAndRest}`
    } else {
      processedLine = indent + trimmedLine
    }

    processed.push(processedLine)
  }

  return processed.join('\n')
}

/**
 * Re-indent the body of every block scalar (`key: |`, `|-`, `>`, `>+`, …) so a
 * single mis-indented line does not make the YAML parser reject the whole
 * document.
 *
 * Copilot Studio tolerates ragged indentation inside these blocks and makers
 * hand-edit them constantly, so real exports routinely contain YAML that a
 * strict parser refuses. Without this repair a lone stray line silently drops
 * an entire component out of the review.
 *
 * A plain dedent is not enough: YAML derives a block's indentation from its
 * *first* line, so a later line indented less than the first one still ends the
 * block early. The repair therefore rewrites the header with an explicit
 * indentation indicator (`|2-`), which pins the block indent regardless of how
 * the first line happens to be indented and preserves relative indentation
 * inside the block.
 */
export function repairBlockScalars(content: string): string {
  const lines = content.split('\n')
  const out: string[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const header = line.match(
      /^(\s*)((?:'[^']+'|"[^"]+"|[\w.-]+)\s*:)\s*([|>])([-+]?)\d*\s*(\r?)$/,
    )
    if (!header) {
      out.push(line)
      continue
    }

    const [, indentText, keyText, blockChar, chomping, carriageReturn] = header
    const parentIndent = indentText.length
    const body: string[] = []
    let j = i + 1
    for (; j < lines.length; j += 1) {
      const candidate = lines[j]
      if (candidate.trim() === '') {
        body.push('')
        continue
      }
      const indent = candidate.match(/^[ \t]*/)?.[0].length ?? 0
      if (indent <= parentIndent) break
      body.push(candidate)
    }

    // Trailing blank lines belong to whatever comes next, not to the block.
    while (body.length && body[body.length - 1] === '') {
      body.pop()
      j -= 1
    }

    if (body.length === 0) {
      out.push(line)
      continue
    }

    const minIndent = Math.min(
      ...body
        .filter((entry) => entry.trim() !== '')
        .map((entry) => entry.match(/^[ \t]*/)?.[0].length ?? 0),
    )

    // The indentation indicator is relative to the parent node, and YAML only
    // allows 1-9, so a fixed offset of two keeps it in range at any depth.
    const blockIndent = 2
    const target = parentIndent + blockIndent

    out.push(`${indentText}${keyText} ${blockChar}${blockIndent}${chomping}${carriageReturn}`)
    for (const entry of body) {
      out.push(entry.trim() === '' ? '' : ' '.repeat(target) + entry.slice(minIndent))
    }
    i = j - 1
  }

  return out.join('\n')
}

/** Cheap structural check so obviously non-YAML payloads never reach the parser. */
export function isValidYamlStructure(content: string): boolean {
  if (!content || content.trim() === '') return false
  if (!/^\s*[\w-]+\s*:/m.test(content)) return false

  const count = (re: RegExp) => (content.match(re) || []).length
  return count(/\[/g) === count(/\]/g) && count(/\{/g) === count(/\}/g)
}

/**
 * Parse a bot component YAML document. Returns null rather than throwing so a
 * single malformed component cannot fail the whole review.
 */
export function parseComponentYaml(content: string): Record<string, unknown> | null {
  if (!content || Buffer.byteLength(content, 'utf8') > MAX_YAML_BYTES) return null
  if (!isValidYamlStructure(content)) return null

  for (const candidate of [preprocessYaml(content), content, repairBlockScalars(content)]) {
    try {
      // `merge: true` keeps merge-key (`<<`) documents parsing the way they did
      // under js-yaml; the parser caps alias expansion, so it stays bounded.
      const parsed = parseYaml(candidate, { merge: true })
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>
    } catch {
      // try the next candidate
    }
  }

  return null
}

const INSTRUCTION_KEYS = [
  'instructions',
  'systemInstructions',
  'prompt',
  'agentInstructions',
  'instruction',
  'systemPrompt',
] as const

const INSTRUCTION_PATTERNS = [
  /(?:^|\n)\s*(?:instructions|prompt|agentInstructions|instruction|systemPrompt)\s*:\s*([\s\S]+?)(?=\n\s*\w+\s*:|$)/i,
  /(?:instructions|prompt|agentInstructions|instruction|systemPrompt)\s*:\s*\n\s+([\s\S]+?)(?=\n\S|\n\s*\w+\s*:|$)/i,
  /(?:instructions|prompt|agentInstructions|instruction|systemPrompt)\s*:\s*([^\n]*(?:\n(?!\w+:)[^\n]*)*)/i,
]

/**
 * The regex fallback below captures a block scalar verbatim, so it picks up the
 * `|-` indicator line and the block's indentation. Strip both, otherwise the
 * literal characters `|-` get sent to the model and inflate the character count
 * shown to the user.
 */
function cleanBlockScalar(value: string): string {
  const lines = value.replace(/\r\n/g, '\n').split('\n')
  if (lines.length && /^[|>][-+]?\d*$/.test(lines[0].trim())) lines.shift()

  const contentLines = lines.filter((line) => line.trim() !== '')
  if (contentLines.length === 0) return ''

  const minIndent = Math.min(
    ...contentLines.map((line) => line.match(/^[ \t]*/)?.[0].length ?? 0),
  )
  return lines
    .map((line) => (line.trim() === '' ? '' : line.slice(minIndent)))
    .join('\n')
    .trim()
}

/**
 * Pull the agent's system instructions out of a parsed Custom GPT component,
 * falling back to a regex sweep of the raw YAML when the key is nested oddly.
 */
export function extractAgentInstructions(
  parsed: Record<string, unknown> | null,
  rawContent = '',
): string {
  for (const key of INSTRUCTION_KEYS) {
    const value = parsed?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }

  for (const pattern of INSTRUCTION_PATTERNS) {
    const extracted = rawContent.match(pattern)?.[1]
    if (!extracted) continue
    const cleaned = cleanBlockScalar(extracted)
    if (cleaned) return cleaned
  }

  return ''
}

interface RawVariable {
  displayName?: string
  description?: string
  name?: string
  VariableName?: string
  VariableDescription?: string
}

export interface ExtractedVariable {
  variableName: string
  displayName?: string
  variableDescription?: string
}

/** Read topic input/output variables from either the map or list YAML shape. */
export function extractVariables(vars: unknown): ExtractedVariable[] {
  if (!vars) return []

  if (Array.isArray(vars)) {
    return vars.map((item) => {
      if (typeof item === 'string') return { variableName: item }
      const variable = item as RawVariable
      return {
        variableName: variable.name || variable.VariableName || '',
        displayName: variable.displayName,
        variableDescription: variable.description || variable.VariableDescription,
      }
    })
  }

  if (typeof vars === 'object') {
    return Object.entries(vars as Record<string, unknown>).map(([key, value]) => {
      const variable = (value ?? {}) as RawVariable
      return {
        variableName: key,
        displayName: variable.displayName,
        variableDescription: variable.description,
      }
    })
  }

  return []
}
