import 'server-only'

import { STATUS_CODES } from 'node:http'

import type {
  DataverseBatchItemResult,
  DataverseBatchRequest,
  DataverseBatchResult,
} from '@/lib/schemas/dataverseBatch'

type BatchRequests = DataverseBatchRequest['requests']
type ItemOutcome = DataverseBatchItemResult['outcome']
interface HttpPart {
  kind: 'http'
  id?: string
  status: number
  headers: Record<string, string>
  body?: unknown
}
type Part = HttpPart | { kind: 'changeset'; parts: HttpPart[] } | { kind: 'invalid' }

class BatchParseError extends Error {}

function boundaryFrom(contentType: string): string {
  if (!/^multipart\/mixed\s*;/i.test(contentType)) throw new BatchParseError()
  const boundaries = [...contentType.matchAll(/;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))(?=\s*(?:;|$))/gi)]
  const boundary = boundaries[0]?.[1] ?? boundaries[0]?.[2]
  if (boundaries.length !== 1 || !boundary || !/^[0-9A-Za-z'()+_,./:=? -]{1,70}$/.test(boundary) || boundary.endsWith(' ')) {
    throw new BatchParseError()
  }
  return boundary
}

function multipartBodies(text: string, contentType: string): string[] {
  const boundary = boundaryFrom(contentType)
  const parts: string[] = []
  let current: string[] | undefined
  let closed = false
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const delimiter = line.replace(/[ \t]+$/, '')
    if (delimiter === `--${boundary}` || delimiter === `--${boundary}--`) {
      if (closed) throw new BatchParseError()
      if (current) parts.push(`${current.join('\n')}\n`)
      if (delimiter === `--${boundary}--`) {
        closed = true
        current = undefined
      } else {
        current = []
      }
    } else if (current) {
      current.push(line)
    } else if (closed && line.trim()) {
      throw new BatchParseError()
    }
  }
  if (!closed || parts.length === 0) throw new BatchParseError()
  return parts
}

function splitHeaders(text: string): { headers: Record<string, string>; body: string } {
  const end = text.indexOf('\n\n')
  if (end < 0) throw new BatchParseError()
  const headers: Record<string, string> = {}
  for (const line of text.slice(0, end).split('\n')) {
    const match = /^([!#$%&'*+\-.^_`|~0-9A-Za-z]+):[ \t]*([^\r\n]*)$/.exec(line)
    if (!match) throw new BatchParseError()
    const key = match[1].toLowerCase()
    if (Object.hasOwn(headers, key)) throw new BatchParseError()
    Object.defineProperty(headers, key, { value: match[2].trim(), enumerable: true })
  }
  return { headers, body: text.slice(end + 2) }
}

function parsePart(text: string, nested = false): Part {
  try {
    const mime = splitHeaders(text)
    const contentType = mime.headers['content-type'] ?? ''
    if (/^multipart\/mixed(?:\s*;|$)/i.test(contentType)) {
      if (nested) throw new BatchParseError()
      const parts = multipartBodies(mime.body, contentType).map(body => parsePart(body, true))
      if (parts.some(part => part.kind !== 'http')) throw new BatchParseError()
      return { kind: 'changeset', parts: parts.filter(part => part.kind === 'http') }
    }
    if (!/^application\/http(?:\s*;|$)/i.test(contentType)) throw new BatchParseError()
    if (mime.headers['content-transfer-encoding'] && mime.headers['content-transfer-encoding'].toLowerCase() !== 'binary') {
      throw new BatchParseError()
    }
    const statusLineEnd = mime.body.indexOf('\n')
    const statusLine = /^HTTP\/1\.[01] ([2-5]\d{2})(?:[ \t]+[^\r\n]*)?$/.exec(mime.body.slice(0, statusLineEnd))
    if (!statusLine) throw new BatchParseError()
    const remainder = mime.body.slice(statusLineEnd + 1)
    const http: ReturnType<typeof splitHeaders> = remainder.startsWith('\n')
      ? { headers: {}, body: remainder.slice(1) }
      : splitHeaders(remainder)
    const status = Number(statusLine[1])
    let body: unknown
    // Failed response bodies can contain internal URLs, record data, and stack traces.
    if (status < 300 && http.body.trim()) {
      if (/\bjson\b/i.test(http.headers['content-type'] ?? '') || /^[{[]/.test(http.body.trim())) {
        try {
          body = JSON.parse(http.body)
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error
          throw new BatchParseError()
        }
      } else {
        body = http.body.trim()
      }
    }
    return { kind: 'http', id: mime.headers['content-id'], status, headers: http.headers, body }
  } catch (error) {
    if (!(error instanceof BatchParseError)) throw error
    return { kind: 'invalid' }
  }
}

function itemResult(
  request: BatchRequests[number],
  inputIndex: number,
  outcome: ItemOutcome,
  part?: HttpPart,
): DataverseBatchItemResult {
  const headers: Record<string, string> = {}
  if (outcome === 'success' && part) {
    for (const name of ['content-type', 'etag', 'odata-entityid', 'location', 'odata-version']) {
      if (part.headers[name]) headers[name] = part.headers[name]
    }
  }
  return {
    id: request.id,
    inputIndex,
    success: outcome === 'success',
    outcome,
    status: part?.status ?? null,
    statusText: part ? STATUS_CODES[part.status] ?? 'Unknown status' : outcome,
    headers,
    ...(outcome === 'success' && part?.body !== undefined ? { body: part.body } : {}),
  }
}

function changesetResults(
  writes: BatchRequests,
  part: Part | undefined,
): {
  outcome: DataverseBatchResult['changesetOutcome']
  errorStatus?: number
  items: Map<string, { outcome: ItemOutcome; part?: HttpPart }>
} {
  const unknown = {
    outcome: 'unparseable' as const,
    items: new Map(writes.map(request => [request.id, { outcome: 'unparseable' as const }])),
  }
  const parts = part?.kind === 'changeset' ? part.parts : part?.kind === 'http' && part.status >= 300 ? [part] : null
  if (!parts?.length) return unknown
  const byId = new Map<string, HttpPart>()
  for (const response of parts) {
    if (response.id !== undefined) {
      if (!writes.some(request => request.id === response.id) || byId.has(response.id)) return unknown
      byId.set(response.id, response)
    }
  }
  const failures = parts.filter(response => response.status >= 300)
  if (failures.length > 1) return unknown
  const failure = failures[0]
  if (failure) {
    if (!failure.id) {
      if (parts.length !== 1) return unknown
      // A changeset-level error proves no writes committed, not which item ran.
      return { outcome: 'rolled_back', errorStatus: failure.status, items: new Map(writes.map(request => [request.id, { outcome: 'rolled_back' }])) }
    }
    if (parts.some(response => !response.id)) return unknown
    const failedIndex = writes.findIndex(request => request.id === failure.id)
    if (writes.slice(failedIndex + 1).some(request => byId.has(request.id))) return unknown
    return {
      outcome: 'rolled_back',
      errorStatus: failure.status,
      items: new Map(writes.map((request, index) => [
        request.id,
        {
          outcome: index === failedIndex ? 'failure' : index < failedIndex ? 'rolled_back' : 'skipped',
          part: byId.get(request.id),
        },
      ])),
    }
  }
  if (byId.size !== writes.length || parts.length !== writes.length) return unknown
  return {
    outcome: 'committed',
    items: new Map(writes.map(request => [request.id, { outcome: 'success', part: byId.get(request.id) }])),
  }
}

/**
 * Matches the route's wire order: one atomic writes-first changeset, then GETs.
 * Results are returned in original input order, never MIME traversal order.
 */
export function parseDataverseBatchResponse(
  text: string,
  contentType: string,
  requests: BatchRequests,
): DataverseBatchResult {
  const writes = requests.filter(request => request.method !== 'GET')
  const reads = requests.filter(request => request.method === 'GET')
  let parts: Part[]
  try {
    parts = multipartBodies(text, contentType).map(body => parsePart(body))
    if (parts.length > reads.length + (writes.length ? 1 : 0)) throw new BatchParseError()
  } catch (error) {
    if (!(error instanceof BatchParseError)) throw error
    parts = []
  }
  const changeset = writes.length ? changesetResults(writes, parts[0]) : undefined
  const mapped = new Map<string, DataverseBatchItemResult>()
  let stopped = changeset?.outcome === 'rolled_back'
  for (const [index, request] of reads.entries()) {
    const part = parts[index + (writes.length ? 1 : 0)]
    let outcome: ItemOutcome = 'unparseable'
    let http: HttpPart | undefined
    if (stopped) {
      // We never request continue-on-error. A response after failure is contradictory.
      outcome = part ? 'unparseable' : 'skipped'
    } else if (part?.kind === 'http' && (part.id === undefined || part.id === request.id)) {
      http = part
      outcome = part.status < 300 ? 'success' : 'failure'
      stopped = outcome === 'failure'
    } else if (part) {
      stopped = false
    }
    mapped.set(request.id, itemResult(request, requests.indexOf(request), outcome, http))
  }
  const responses = requests.map((request, index) => {
    if (request.method === 'GET') return mapped.get(request.id)!
    const result = changeset?.items.get(request.id)
    return itemResult(request, index, result?.outcome ?? 'unparseable', result?.part)
  })
  const success = responses.every(response => response.success)
  const outcome = responses.some(response => response.outcome === 'unparseable')
    ? 'unparseable'
    : success ? 'success' : responses.some(response => response.success) ? 'partial' : 'failure'
  return {
    success, outcome,
    changesetOutcome: changeset?.outcome ?? 'not_present',
    changesetErrorStatus: changeset?.errorStatus ?? null,
    totalRequests: requests.length, responses,
  }
}
