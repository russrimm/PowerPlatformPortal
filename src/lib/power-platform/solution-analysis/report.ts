import type { FindingSeverity } from './types'

export type ReportBlock =
  | { type: 'heading'; text: string; level: number }
  | { type: 'paragraph' | 'code' | 'quote'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: ReportBlock[][] }
  | { type: 'table'; headers: string[]; rows: string[][] }

export interface ReportSection {
  title: string
  kind: 'ai' | 'evidence' | 'overview'
  blocks: ReportBlock[]
  sourceHeadingLevel?: number
}

export interface AnalysisReport {
  title: string
  fileName: string
  findings: Record<FindingSeverity, number>
  sections: ReportSection[]
}

export interface InlinePart {
  type: 'text' | 'strong' | 'em' | 'code' | 'link'
  text: string
  href?: string
}

// Model output never becomes HTML. Unsupported markup remains readable text.
export function reportInline(text: string): InlinePart[] {
  const pattern = /(`+)([\s\S]*?)\1|!?\[([^\]]*)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|(?<![\p{L}\p{N}_])__([^_]+)__(?![\p{L}\p{N}_])|\*([^*]+)\*|(?<![\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu
  const parts: InlinePart[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > cursor) parts.push({ type: 'text', text: text.slice(cursor, index) })
    if (match[1]) parts.push({ type: 'code', text: match[2] })
    else if (match[3] !== undefined) {
      const href = /^https?:\/\/[^<>"\s]+$/i.test(match[4]) ? match[4] : undefined
      parts.push(href
        ? { type: 'link', text: match[3] || href, href }
        : { type: 'text', text: `${match[3]} (${match[4]})` })
    } else if (match[5] || match[6]) {
      parts.push({ type: 'strong', text: match[5] ?? match[6] })
    } else parts.push({ type: 'em', text: match[7] ?? match[8] })
    cursor = index + match[0].length
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) })
  return parts
}

export function reportPlainText(text: string, includeUrls = false): string {
  return reportInline(text).map(part => {
    if (part.type === 'code' || part.type === 'text') return part.text
    const label = reportPlainText(part.text)
    return part.href && includeUrls && label !== part.href ? `${label} (${part.href})` : label
  }).join('')
}

function tableCells(line: string): string[] {
  // Escaped pipes and pipes within code are cell content, not delimiters.
  const cells: string[] = []
  let cell = ''
  let code = false
  const value = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '\\' && value[i + 1] === '|') { cell += '|'; i += 1 }
    else if (value[i] === '`') { code = !code; cell += value[i] }
    else if (value[i] === '|' && !code) { cells.push(cell.trim()); cell = '' }
    else cell += value[i]
  }
  cells.push(cell.trim())
  return cells
}

const bullet = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/
const tableSeparator = (line: string) =>
  line.includes('|') && tableCells(line).every(cell => /^:?-{3,}:?$/.test(cell))

export function parseReportBlocks(markdown: string): ReportBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReportBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim() || /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { i += 1; continue }
    const fence = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence) {
      const content: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) content.push(lines[i++])
      blocks.push({ type: 'code', text: content.join('\n') })
      if (i < lines.length) i += 1
      continue
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?$/)
    if (heading) {
      blocks.push({ type: 'heading', text: heading[2], level: heading[1].length })
      i += 1
      continue
    }
    if (i + 1 < lines.length && tableSeparator(lines[i + 1])) {
      const headers = tableCells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(tableCells(lines[i++]))
      blocks.push({ type: 'table', headers, rows })
      continue
    }
    const first = line.match(bullet)
    if (first) {
      const ordered = /^\d/.test(first[2])
      const indent = first[1].length
      const items: ReportBlock[][] = []
      while (i < lines.length) {
        const item = lines[i].match(bullet)
        if (!item || item[1].length !== indent || /^\d/.test(item[2]) !== ordered) break
        const content = [item[3]]
        const contentIndent = item[1].length + item[2].length + 1
        i += 1
        while (i < lines.length) {
          if (!lines[i].trim()) {
            if (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) { content.push(''); i += 1; continue }
            break
          }
          const leading = lines[i].match(/^\s*/)?.[0].length ?? 0
          if (leading <= indent) break
          content.push(lines[i++].slice(Math.min(leading, contentIndent)))
        }
        items.push(parseReportBlocks(content.join('\n')))
        while (i < lines.length && !lines[i].trim()) i += 1
      }
      blocks.push({ type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items })
      continue
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''))
      blocks.push({ type: 'quote', text: quote.join('\n') })
      continue
    }
    // Keep unfamiliar syntax and every nonblank prose line rather than dropping evidence.
    blocks.push({ type: 'paragraph', text: line })
    i += 1
  }
  return blocks
}

