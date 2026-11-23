import 'server-only'
import { createHash } from 'node:crypto'
import AdmZip from 'adm-zip'
import type { ExtractedText, SolutionExtraction, SolutionFileEntry } from './types'

/**
 * Extracts a Power Platform solution ZIP into text buckets plus the nested
 * Canvas App archives, under explicit memory budgets.
 *
 * The previous inline implementation deduplicated with a
 * `first100 + length + last100` fingerprint, which collides readily across the
 * boilerplate-heavy XML that Dataverse emits and silently discarded real files.
 * This uses SHA-256 over the full content instead.
 */

/** Per-file cap. Files larger than this are cataloged but not read. */
const MAX_FILE_BYTES = 2 * 1024 * 1024

/** Ceiling on total text held in memory across all buckets. */
const MAX_TOTAL_TEXT_BYTES = 48 * 1024 * 1024

/** Ceiling on total bytes of nested `.msapp` archives retained for analysis. */
const MAX_CANVAS_ARCHIVE_BYTES = 64 * 1024 * 1024

/** Guards against a zip bomb before any content is read. */
const MAX_ENTRIES = 25_000

const TEXT_EXTENSIONS = new Set([
  'js',
  'ts',
  'css',
  'html',
  'htm',
  'txt',
  'md',
  'yaml',
  'yml',
  'csv',
  'resx',
  'config',
  'xaml',
])

function emptyBucket(): ExtractedText {
  return { contents: {}, duplicatePaths: [] }
}

function extensionOf(path: string): string {
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'unknown'
  return base.slice(dot + 1).toLowerCase()
}

/**
 * Rejects absolute paths and `..` traversal.
 *
 * Nothing here writes to disk, but a traversal path would let a hostile archive
 * overwrite a legitimate entry's key in the content maps and hide it from the
 * analyzers.
 */
function isSafeEntryPath(path: string): boolean {
  if (!path) return false
  if (path.startsWith('/') || path.startsWith('\\')) return false
  if (/^[a-zA-Z]:[\\/]/.test(path)) return false
  return !path.split(/[\\/]/).includes('..')
}

/** True when the buffer starts with a local file header (`PK\x03\x04`). */
function looksLikeZip(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  )
}

/**
 * Reads a solution archive.
 *
 * @param buffer Raw `.zip` bytes.
 * @throws When the buffer is not a readable ZIP archive.
 */
export function extractSolution(buffer: Buffer): SolutionExtraction {
  const extraction: SolutionExtraction = {
    files: [],
    directories: [],
    filesByType: {},
    totalFiles: 0,
    totalUncompressedBytes: 0,
    archiveBytes: buffer.length,
    xml: emptyBucket(),
    json: emptyBucket(),
    text: emptyBucket(),
    canvasArchives: {},
    warnings: [],
  }

  if (!looksLikeZip(buffer)) {
    throw new Error(
      'That file is not a ZIP archive. Export the solution from the Power Apps maker portal and upload the .zip.',
    )
  }

  let zip: AdmZip
  let entries: AdmZip.IZipEntry[]
  try {
    zip = new AdmZip(buffer)
    entries = zip.getEntries()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`The solution archive could not be opened: ${detail}`)
  }

  if (entries.length === 0) {
    throw new Error('The solution archive is empty.')
  }

  if (entries.length > MAX_ENTRIES) {
    extraction.warnings.push(
      `Archive contains ${entries.length} entries; only the first ${MAX_ENTRIES} were examined.`,
    )
    entries = entries.slice(0, MAX_ENTRIES)
  }

  // Content hash → first path that produced it, so duplicates are reported
  // rather than silently dropped.
  const seenContent = new Map<string, string>()
  let textBudget = MAX_TOTAL_TEXT_BYTES
  let canvasBudget = MAX_CANVAS_ARCHIVE_BYTES

  const readEntry = (entry: AdmZip.IZipEntry, containerPath?: string) => {
    const path = entry.entryName

    if (!isSafeEntryPath(path)) {
      extraction.warnings.push(`Skipped unsafe archive path: ${path}`)
      return
    }

    if (entry.isDirectory) {
      extraction.directories.push(path.replace(/\/$/, ''))
      return
    }

    const size = entry.header.size
    const extension = extensionOf(path)
    const file: SolutionFileEntry = { path, size, extension }
    if (containerPath) file.container = containerPath

    extraction.files.push(file)
    extraction.filesByType[extension] = (extraction.filesByType[extension] ?? 0) + 1
    extraction.totalUncompressedBytes += size

    if (size === 0) return

    // Nested Canvas App archives are kept as buffers for the msapp analyzer.
    if (extension === 'msapp' && !containerPath) {
      if (size > canvasBudget) {
        extraction.warnings.push(
          `Canvas App ${path} (${(size / 1024 / 1024).toFixed(1)} MB) exceeded the analysis budget and was skipped.`,
        )
        return
      }
      try {
        const data = entry.getData()
        extraction.canvasArchives[path] = data
        canvasBudget -= data.length
      } catch {
        extraction.warnings.push(`Canvas App ${path} could not be read from the solution archive.`)
      }
      return
    }

    const isTextual =
      extension === 'xml' || extension === 'json' || TEXT_EXTENSIONS.has(extension)
    if (!isTextual) return

    if (size > MAX_FILE_BYTES) {
      extraction.warnings.push(
        `${path} is ${(size / 1024 / 1024).toFixed(1)} MB and was cataloged but not parsed.`,
      )
      return
    }

    if (size > textBudget) {
      extraction.warnings.push(
        `Text extraction budget reached; ${path} and later files were not parsed.`,
      )
      return
    }

    let content: string
    try {
      content = zip.readAsText(entry)
    } catch {
      extraction.warnings.push(`Could not read ${path} as text.`)
      return
    }

    textBudget -= size

    const hash = createHash('sha256').update(content).digest('hex')
    const original = seenContent.get(hash)
    const bucket =
      extension === 'xml' ? extraction.xml : extension === 'json' ? extraction.json : extraction.text

    if (original) {
      bucket.duplicatePaths.push(path)
      return
    }

    seenContent.set(hash, path)
    bucket.contents[path] = content
  }

  // Sorted so dedupe is deterministic: the same archive always keeps the same
  // representative path for byte-identical files, regardless of ZIP ordering.
  for (const entry of [...entries].sort((a, b) => a.entryName.localeCompare(b.entryName))) {
    readEntry(entry)
  }

  extraction.totalFiles = extraction.files.length
  return extraction
}

/** Total number of files skipped as byte-identical duplicates. */
export function countDuplicates(extraction: SolutionExtraction): number {
  return (
    extraction.xml.duplicatePaths.length +
    extraction.json.duplicatePaths.length +
    extraction.text.duplicatePaths.length
  )
}

/** Finds the first extracted file whose path matches `predicate`. */
export function findContent(
  bucket: ExtractedText,
  predicate: (path: string) => boolean,
): { path: string; content: string } | null {
  for (const [path, content] of Object.entries(bucket.contents)) {
    if (predicate(path)) return { path, content }
  }
  return null
}
