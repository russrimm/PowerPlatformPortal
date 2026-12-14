import 'server-only'
import { createHash } from 'node:crypto'
import { openSafeZip, SOLUTION_ZIP_LIMITS, ZipLimitError } from './safe-zip'
import type { ExtractedText, SolutionExtraction, SolutionFileEntry } from './types'

/**
 * Extracts a Power Platform solution ZIP into text buckets plus the nested
 * Canvas App archives, under explicit memory budgets.
 *
 * Archive safety (entry count, per-entry and total decompressed size, path
 * rules, symlinks, compression ratio) is enforced by `safe-zip.ts`. This module
 * adds the text budget and de-duplicates byte-identical files with SHA-256 over
 * the full content, so boilerplate-heavy XML is never silently discarded by a
 * weak fingerprint.
 */

/** Per-file cap for text that is parsed. Larger files are cataloged but not read. */
const MAX_FILE_BYTES = 2 * 1024 * 1024

/** Ceiling on total text held in memory across all buckets. */
const MAX_TOTAL_TEXT_BYTES = 48 * 1024 * 1024

/** Ceiling on total bytes of nested `.msapp` archives retained for analysis. */
const MAX_CANVAS_ARCHIVE_BYTES = 64 * 1024 * 1024

const TEXT_EXTENSIONS = new Set([
  'js', 'ts', 'css', 'html', 'htm', 'txt', 'md', 'yaml', 'yml', 'csv', 'resx', 'config', 'xaml',
])

function emptyBucket(): ExtractedText {
  return { contents: {}, duplicatePaths: [] }
}

/** An extraction with nothing in it, for metadata-only analysis. */
export function emptyExtraction(): SolutionExtraction {
  return {
    files: [], directories: [], filesByType: {}, totalFiles: 0, totalUncompressedBytes: 0, archiveBytes: 0,
    xml: emptyBucket(), json: emptyBucket(), text: emptyBucket(), canvasArchives: {}, warnings: [], partial: false,
  }
}

function extensionOf(path: string): string {
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'unknown'
  return base.slice(dot + 1).toLowerCase()
}

/**
 * Reads a solution archive.
 *
 * @param buffer Raw `.zip` bytes.
 * @throws When the buffer is not a readable ZIP archive or exceeds the size cap.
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
    partial: false,
  }

  let zip
  try {
    zip = openSafeZip(buffer, SOLUTION_ZIP_LIMITS)
  } catch (error) {
    if (error instanceof ZipLimitError) {
      throw new Error(
        error.message === 'The file is not a ZIP archive.'
          ? 'That file is not a ZIP archive. Export the solution from the Power Apps maker portal and upload the .zip.'
          : error.message,
      )
    }
    throw error
  }
  extraction.warnings.push(...zip.warnings)
  extraction.partial = zip.partial

  const seenContent = new Map<string, string>()
  let textBudget = MAX_TOTAL_TEXT_BYTES
  let canvasBudget = MAX_CANVAS_ARCHIVE_BYTES

  for (const entry of zip.entries) {
    const path = entry.name

    if (entry.isDirectory) {
      extraction.directories.push(path.replace(/\/$/, ''))
      continue
    }

    const extension = extensionOf(path)
    const file: SolutionFileEntry = { path, size: entry.size, extension }
    extraction.files.push(file)
    extraction.filesByType[extension] = (extraction.filesByType[extension] ?? 0) + 1
    extraction.totalUncompressedBytes += entry.size

    if (entry.size === 0) continue

    // Nested Canvas App archives are kept as buffers for the msapp analyzer.
    if (extension === 'msapp') {
      if (entry.size > canvasBudget) {
        extraction.warnings.push(
          `Canvas App ${path} (${(entry.size / 1024 / 1024).toFixed(1)} MB) exceeded the analysis budget and was skipped.`,
        )
        extraction.partial = true
        continue
      }
      try {
        const data = entry.read()
        extraction.canvasArchives[path] = data
        canvasBudget -= data.length
      } catch {
        extraction.warnings.push(`Canvas App ${path} could not be read from the solution archive.`)
        extraction.partial = true
      }
      continue
    }

    const isTextual = extension === 'xml' || extension === 'json' || TEXT_EXTENSIONS.has(extension)
    if (!isTextual) continue

    if (entry.size > MAX_FILE_BYTES) {
      extraction.warnings.push(`${path} is ${(entry.size / 1024 / 1024).toFixed(1)} MB and was cataloged but not parsed.`)
      extraction.partial = true
      continue
    }

    if (entry.size > textBudget) {
      extraction.warnings.push(`Text extraction budget reached; ${path} and later files were not parsed.`)
      extraction.partial = true
      continue
    }

    let content: string
    try {
      content = entry.read().toString('utf8')
    } catch {
      extraction.warnings.push(`Could not read ${path} as text.`)
      extraction.partial = true
      continue
    }

    textBudget -= entry.size

    const hash = createHash('sha256').update(content).digest('hex')
    const original = seenContent.get(hash)
    const bucket = extension === 'xml' ? extraction.xml : extension === 'json' ? extraction.json : extraction.text

    if (original) {
      bucket.duplicatePaths.push(path)
      continue
    }

    seenContent.set(hash, path)
    bucket.contents[path] = content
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
