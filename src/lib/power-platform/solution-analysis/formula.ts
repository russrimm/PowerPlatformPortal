/**
 * Linear-time Power Fx scanner.
 *
 * Solution content is untrusted, so nothing here evaluates a formula and
 * nothing uses a backtracking regular expression over formula text. One pass
 * produces tokens, a second pass matches brackets, and every later check walks
 * those arrays. Input is capped by {@link MAX_FORMULA_CHARS}.
 */

export const MAX_FORMULA_CHARS = 50_000

export type TokenKind = 'id' | 'str' | 'num' | 'op' | 'punct'

export interface Token {
  kind: TokenKind
  /** Identifier name (unquoted), string contents (unescaped), or the raw text. */
  text: string
  start: number
  end: number
  /** True for `'Quoted Name'` identifiers. */
  quoted?: boolean
}

export interface FormulaCall {
  name: string
  /** Token index of the name. */
  nameIndex: number
  /** Token index of the opening parenthesis. */
  open: number
  /** Token index of the matching closing parenthesis, or the token count when unbalanced. */
  close: number
  /** Number of enclosing If calls. */
  ifAncestors: number
  /** Names of enclosing calls, outermost first. */
  ancestors: string[]
}

export interface FormulaFacts {
  length: number
  truncated: boolean
  balanced: boolean
  tokens: Token[]
  calls: FormulaCall[]
  functionUsage: Record<string, number>
  strings: { value: string; tokenIndex: number }[]
  /** Top-level statements separated by `;`. */
  statements: { start: number; end: number }[]
  maxDepth: number
  maxIfDepth: number
  /** Distinct identifier names, as written. */
  identifiers: Set<string>
  complexity: number
}

const OPERATOR_CHARS = new Set('+-*/^&=<>!|%@'.split(''))
const PUNCTUATION = new Set('()[]{},;.:'.split(''))

function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) > 127
}

function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch) || ch.charCodeAt(0) > 127
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

export function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  const length = source.length
  let i = 0

  while (i < length) {
    const ch = source[i]

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }

    if (ch === '/' && source[i + 1] === '/') {
      while (i < length && source[i] !== '\n') i += 1
      continue
    }

    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? length : end + 2
      continue
    }

    if (ch === '"' || (ch === '$' && source[i + 1] === '"')) {
      const start = i
      i += ch === '$' ? 2 : 1
      let value = ''
      while (i < length) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            value += '"'
            i += 2
            continue
          }
          i += 1
          break
        }
        value += source[i]
        i += 1
      }
      tokens.push({ kind: 'str', text: value, start, end: i })
      continue
    }

    if (ch === "'") {
      const start = i
      i += 1
      let value = ''
      while (i < length) {
        if (source[i] === "'") {
          if (source[i + 1] === "'") {
            value += "'"
            i += 2
            continue
          }
          i += 1
          break
        }
        value += source[i]
        i += 1
      }
      tokens.push({ kind: 'id', text: value, start, end: i, quoted: true })
      continue
    }

    if (isDigit(ch)) {
      const start = i
      while (i < length && (isDigit(source[i]) || source[i] === '.')) i += 1
      tokens.push({ kind: 'num', text: source.slice(start, i), start, end: i })
      continue
    }

    if (isIdentifierStart(ch)) {
      const start = i
      while (i < length && isIdentifierPart(source[i])) i += 1
      tokens.push({ kind: 'id', text: source.slice(start, i), start, end: i })
      continue
    }

    if (PUNCTUATION.has(ch)) {
      tokens.push({ kind: 'punct', text: ch, start: i, end: i + 1 })
      i += 1
      continue
    }

    if (OPERATOR_CHARS.has(ch)) {
      const start = i
      while (i < length && OPERATOR_CHARS.has(source[i])) i += 1
      tokens.push({ kind: 'op', text: source.slice(start, i), start, end: i })
      continue
    }

    // Unknown character: skip it rather than loop.
    i += 1
  }

  return tokens
}

/** Removes the leading `=` that Power Fx YAML puts on formula values. */
export function stripFormulaPrefix(source: string): string {
  const trimmed = source.trimStart()
  return trimmed.startsWith('=') ? trimmed.slice(1) : trimmed
}

export function scanFormula(raw: string): FormulaFacts {
  const stripped = stripFormulaPrefix(raw)
  const truncated = stripped.length > MAX_FORMULA_CHARS
  const source = truncated ? stripped.slice(0, MAX_FORMULA_CHARS) : stripped
  const tokens = tokenize(source)

  const calls: FormulaCall[] = []
  const functionUsage: Record<string, number> = {}
  const strings: { value: string; tokenIndex: number }[] = []
  const identifiers = new Set<string>()
  const statements: { start: number; end: number }[] = []

  interface Frame { callIndex: number | null; isIf: boolean; name: string }
  const stack: Frame[] = []
  let maxDepth = 0
  let maxIfDepth = 0
  let balanced = true
  let statementStart = 0

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]

    if (token.kind === 'str') strings.push({ value: token.text, tokenIndex: index })
    if (token.kind === 'id') identifiers.add(token.text)

    if (token.kind === 'punct') {
      if (token.text === '(' || token.text === '[' || token.text === '{') {
        let callIndex: number | null = null
        let name = ''
        const previous = tokens[index - 1]
        if (token.text === '(' && previous && previous.kind === 'id' && !previous.quoted) {
          name = previous.text
          const ifAncestors = stack.filter((frame) => frame.isIf).length
          callIndex = calls.length
          calls.push({
            name,
            nameIndex: index - 1,
            open: index,
            close: tokens.length,
            ifAncestors,
            ancestors: stack.filter((frame) => frame.name).map((frame) => frame.name),
          })
          functionUsage[name] = (functionUsage[name] ?? 0) + 1
          if (name === 'If') maxIfDepth = Math.max(maxIfDepth, ifAncestors + 1)
        }
        stack.push({ callIndex, isIf: name === 'If', name })
        maxDepth = Math.max(maxDepth, stack.length)
        continue
      }

      if (token.text === ')' || token.text === ']' || token.text === '}') {
        const frame = stack.pop()
        if (!frame) {
          balanced = false
          continue
        }
        if (frame.callIndex !== null) calls[frame.callIndex].close = index
        continue
      }

      if (token.text === ';' && stack.length === 0) {
        if (index > statementStart) statements.push({ start: statementStart, end: index })
        statementStart = index + 1
      }
    }
  }

  if (stack.length > 0) balanced = false
  if (tokens.length > statementStart) statements.push({ start: statementStart, end: tokens.length })

  const complexity = calls.length + 2 * maxDepth + 3 * maxIfDepth + statements.length

  return {
    length: stripped.length,
    truncated,
    balanced,
    tokens,
    calls,
    functionUsage,
    strings,
    statements,
    maxDepth,
    maxIfDepth,
    identifiers,
    complexity,
  }
}

/** Calls nested inside `call`, in source order. */
export function descendantCalls(facts: FormulaFacts, call: FormulaCall): FormulaCall[] {
  const result: FormulaCall[] = []
  const callIndex = facts.calls.indexOf(call)
  for (let i = callIndex + 1; i < facts.calls.length; i += 1) {
    const candidate = facts.calls[i]
    if (candidate.open > call.close) break
    result.push(candidate)
  }
  return result
}

/** Source text of the argument list of a call, without the outer parentheses. */
export function callSource(source: string, facts: FormulaFacts, call: FormulaCall): string {
  const startToken = facts.tokens[call.open + 1]
  const endToken = facts.tokens[call.close - 1]
  if (!startToken || !endToken || call.close <= call.open + 1) return ''
  const body = stripFormulaPrefix(source)
  return body.slice(startToken.start, endToken.end)
}

/**
 * Splits a call's arguments on top-level commas and returns the token range of
 * each argument.
 */
export function callArguments(facts: FormulaFacts, call: FormulaCall): { start: number; end: number }[] {
  const args: { start: number; end: number }[] = []
  let depth = 0
  let start = call.open + 1
  for (let index = call.open + 1; index < call.close; index += 1) {
    const token = facts.tokens[index]
    if (token.kind !== 'punct') continue
    if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
    else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
    else if (token.text === ',' && depth === 0) {
      args.push({ start, end: index })
      start = index + 1
    }
  }
  if (call.close > start) args.push({ start, end: call.close })
  return args
}
