import { XMLParser } from 'fast-xml-parser'

/**
 * XML reading for solution packages.
 *
 * Solution XML written by Dataverse never contains a document type
 * declaration, so any `<!DOCTYPE` or `<!ENTITY` is treated as hostile and the
 * document is not parsed. That removes external entities (XXE), parameter
 * entities and entity-expansion bombs before the parser runs. Input size is
 * capped by the extraction step (2 MB per file) and re-checked here.
 */

export const MAX_XML_CHARS = 2 * 1024 * 1024

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseAttributeValue: false,
  parseTagValue: false,
  // Dataverse mixes casing across export versions (`Entity` vs `entity`).
  transformTagName: (tag) => tag.toLowerCase(),
  transformAttributeName: (attr) => attr.toLowerCase(),
})

export type XmlNode = Record<string, unknown>

const DTD_PATTERN = /<!\s*(?:DOCTYPE|ENTITY)/i

/** Parses XML or returns `null` for DTDs, oversized input and malformed documents. */
export function safeParseXml(xml: string): XmlNode | null {
  if (xml.length > MAX_XML_CHARS || DTD_PATTERN.test(xml)) return null
  try {
    return parser.parse(xml) as XmlNode
  } catch {
    return null
  }
}

/** Normalizes fast-xml-parser output, which collapses single children. */
export function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** Reads a scalar, whether it arrived as a string or a `{ '#text': ... }` node. */
export function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number') return String(value)
  if (value && typeof value === 'object') {
    const text = (value as XmlNode)['#text']
    if (typeof text === 'string') return text.trim() || undefined
    const attr = (value as XmlNode)['@_default']
    if (typeof attr === 'string') return attr.trim() || undefined
  }
  return undefined
}

/** Depth-first search for the first node under `root` with the given tag. */
export function findNode(root: unknown, tag: string, depth = 0): XmlNode | null {
  if (!root || typeof root !== 'object' || depth > 12) return null
  const node = root as XmlNode
  if (node[tag] && typeof node[tag] === 'object') return node[tag] as XmlNode
  for (const value of Object.values(node)) {
    for (const child of toArray(value)) {
      const found = findNode(child, tag, depth + 1)
      if (found) return found
    }
  }
  return null
}

/** Collects every node with the given tag, at any depth. */
export function collectNodes(root: unknown, tag: string, depth = 0, out: XmlNode[] = []): XmlNode[] {
  if (!root || typeof root !== 'object' || depth > 12) return out
  const node = root as XmlNode
  for (const [key, value] of Object.entries(node)) {
    if (key === tag) {
      for (const item of toArray(value)) {
        if (item && typeof item === 'object') out.push(item as XmlNode)
      }
    }
    for (const item of toArray(value)) collectNodes(item, tag, depth + 1, out)
  }
  return out
}
