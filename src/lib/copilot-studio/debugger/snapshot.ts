import 'server-only'

import JSZip from 'jszip'
import { parse as parseYaml } from 'yaml'
import type { DebugComponentRow } from './components'

/** Upload size limit for a snapshot ZIP or pasted transcript JSON. */
export const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024
const MAX_ENTRIES = 200
const MAX_DIALOG_BYTES = 25 * 1024 * 1024
const MAX_BOT_CONTENT_BYTES = 2 * 1024 * 1024
const MAX_COMPONENTS = 5000

/** Client-safe message; never includes parser internals. */
export class SnapshotFormatError extends Error {
  readonly status = 422
  readonly clientDetail: string
  constructor(detail: string) {
    super(detail)
    this.clientDetail = detail
  }
}

export interface ParsedSnapshot {
  activities: unknown[]
  components: DebugComponentRow[]
  warnings: string[]
}

type ZipEntry = JSZip.JSZipObject & { _data?: { uncompressedSize?: number } }

function basename(name: string): string {
  return name.split('/').pop()?.toLowerCase() ?? ''
}

function depth(name: string): number {
  return name.split('/').length
}

/**
 * Streams an entry and stops as soon as it exceeds `limit`, so a ZIP whose
 * headers understate the decompressed size cannot exhaust memory.
 */
async function readEntry(entry: ZipEntry, limit: number): Promise<string | null> {
  const declared = entry._data?.uncompressedSize
  if (typeof declared === 'number' && declared > limit) return null
  const stream = entry.nodeStream('nodebuffer')
  const chunks: Buffer[] = []
  let total = 0
  return new Promise<string | null>((resolve, reject) => {
    let settled = false
    const finish = (value: string | null, error?: unknown) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value)
    }
    stream.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.byteLength
      if (total > limit) {
        finish(null)
        const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void }
        destroyable.destroy?.()
        return
      }
      chunks.push(chunk)
    })
    stream.on('error', () => finish(null, new SnapshotFormatError('A file in the archive could not be read.')))
    stream.on('end', () => finish(Buffer.concat(chunks).toString('utf8')))
  })
}

/** Accepts a bare activity array or `{ activities: [...] }`. */
export function activitiesFromJson(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') {
    const activities = (value as Record<string, unknown>).activities
    if (Array.isArray(activities)) return activities
  }
  return null
}

function stringField(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

/**
 * Collects any object in the bot definition that names a schema, so plan step
 * identifiers resolve to display names. The structure of `botContent.yml` is
 * not documented, so this walks the tree instead of assuming a layout.
 */
export function componentsFromBotContent(document: unknown): DebugComponentRow[] {
  const rows: DebugComponentRow[] = []
  const stack: unknown[] = [document]
  let visited = 0
  while (stack.length && rows.length < MAX_COMPONENTS && visited < 200_000) {
    const node = stack.pop()
    visited += 1
    if (Array.isArray(node)) {
      stack.push(...node)
      continue
    }
    if (!node || typeof node !== 'object') continue
    const obj = node as Record<string, unknown>
    const schemaname = stringField(obj, ['schemaName', 'schemaname'])
    if (schemaname) {
      const name = stringField(obj, ['displayName', 'name']) ?? schemaname
      const kinds: string[] = []
      for (const candidate of [obj.kind, (obj.action as Record<string, unknown> | undefined)?.kind,
        ((obj.dialog as Record<string, unknown> | undefined)?.action as Record<string, unknown> | undefined)?.kind]) {
        if (typeof candidate === 'string') kinds.push(`kind: ${candidate}`)
      }
      rows.push({ schemaname, name, data: kinds.join('\n') || null })
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') stack.push(value)
    }
  }
  return rows
}

export async function parseSnapshotZip(bytes: Uint8Array): Promise<ParsedSnapshot> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new SnapshotFormatError('The file is not a valid ZIP archive.')
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir) as ZipEntry[]
  if (entries.length > MAX_ENTRIES) {
    throw new SnapshotFormatError(`The archive has more than ${MAX_ENTRIES} files, which is not a Copilot Studio snapshot.`)
  }

  const byDepth = (name: string) => entries
    .filter((entry) => basename(entry.name) === name)
    .sort((a, b) => depth(a.name) - depth(b.name))[0]

  const dialogEntry = byDepth('dialog.json')
  if (!dialogEntry) {
    throw new SnapshotFormatError('The archive does not contain dialog.json. Download the snapshot from the Copilot Studio test pane.')
  }
  const dialogText = await readEntry(dialogEntry, MAX_DIALOG_BYTES)
  if (dialogText === null) throw new SnapshotFormatError('dialog.json is too large to analyze.')

  let dialog: unknown
  try {
    dialog = JSON.parse(dialogText)
  } catch {
    throw new SnapshotFormatError('dialog.json is not valid JSON.')
  }
  const activities = activitiesFromJson(dialog)
  if (!activities) throw new SnapshotFormatError('dialog.json does not contain a list of activities.')

  const warnings: string[] = []
  let components: DebugComponentRow[] = []
  const botContentEntry = byDepth('botcontent.yml') ?? byDepth('botcontent.yaml')
  if (!botContentEntry) {
    warnings.push('The snapshot has no botContent.yml, so step names show raw identifiers.')
  } else {
    const text = await readEntry(botContentEntry, MAX_BOT_CONTENT_BYTES)
    if (text === null) {
      warnings.push('botContent.yml is too large to read, so step names show raw identifiers.')
    } else {
      try {
        components = componentsFromBotContent(parseYaml(text, { maxAliasCount: 50, prettyErrors: false }))
      } catch {
        warnings.push('botContent.yml could not be read, so step names show raw identifiers.')
      }
    }
  }

  return { activities, components, warnings }
}
