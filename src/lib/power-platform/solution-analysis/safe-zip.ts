import AdmZip from 'adm-zip'

/**
 * Bounded ZIP reader for hostile archives.
 *
 * Nothing is ever extracted to disk, but a hostile archive can still exhaust
 * memory (zip bomb), hide a legitimate entry behind a traversal path, or carry
 * a symlink. This wrapper enforces, before and while reading:
 *
 *  - a cap on compressed size, entry count, per-entry and total decompressed
 *    size, and path depth;
 *  - rejection of absolute paths, drive letters, `..` segments, NUL bytes and
 *    symlink entries (skipped with a warning, never followed);
 *  - a suspicious-compression-ratio check on large entries;
 *  - a running decompressed-byte budget, enforced on the bytes actually read
 *    (adm-zip additionally caps inflation at the declared size).
 */

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipLimitError'
  }
}

export interface ZipLimits {
  maxCompressedBytes: number
  maxEntries: number
  maxEntryBytes: number
  maxTotalBytes: number
  maxDepth: number
  /** Entries at least this large are checked against `maxRatio`. */
  ratioCheckBytes: number
  maxRatio: number
}

export const SOLUTION_ZIP_LIMITS: ZipLimits = {
  maxCompressedBytes: 100 * 1024 * 1024,
  maxEntries: 25_000,
  maxEntryBytes: 16 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxDepth: 24,
  ratioCheckBytes: 512 * 1024,
  maxRatio: 200,
}

export const MSAPP_ZIP_LIMITS: ZipLimits = {
  maxCompressedBytes: 64 * 1024 * 1024,
  maxEntries: 10_000,
  maxEntryBytes: 8 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxDepth: 16,
  ratioCheckBytes: 512 * 1024,
  maxRatio: 200,
}

export interface SafeZipEntry {
  /** Normalized with forward slashes. */
  name: string
  size: number
  compressedSize: number
  isDirectory: boolean
  /** Reads and decompresses the entry, charging the shared budget. */
  read(): Buffer
}

export interface SafeZip {
  entries: SafeZipEntry[]
  warnings: string[]
  /** True when entries were skipped because of a limit, so results are partial. */
  partial: boolean
}

export function isSafeEntryName(name: string, maxDepth: number): boolean {
  if (!name || name.includes('\0')) return false
  if (name.startsWith('/') || name.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(name)) return false
  const segments = name.split(/[\\/]/)
  if (segments.includes('..')) return false
  return segments.filter(Boolean).length <= maxDepth
}

function isSymlink(attr: number): boolean {
  return ((attr >>> 16) & 0xf000) === 0xa000
}

/** True when the buffer starts with a local file header (`PK\x03\x04`). */
export function looksLikeZip(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04
}

export function openSafeZip(buffer: Buffer, limits: ZipLimits): SafeZip {
  if (buffer.length > limits.maxCompressedBytes) {
    throw new ZipLimitError('The archive exceeds the supported size.')
  }
  if (!looksLikeZip(buffer)) throw new ZipLimitError('The file is not a ZIP archive.')

  let zip: AdmZip
  let raw: AdmZip.IZipEntry[]
  try {
    zip = new AdmZip(buffer)
    raw = zip.getEntries()
  } catch {
    throw new ZipLimitError('The archive could not be opened.')
  }
  if (raw.length === 0) throw new ZipLimitError('The archive is empty.')

  const warnings: string[] = []
  let partial = false
  let skippedUnsafe = 0
  let skippedSymlinks = 0
  let skippedRatio = 0
  let skippedLarge = 0

  // Sorted so which entries survive a cap is deterministic.
  const ordered = [...raw].sort((a, b) => a.entryName.localeCompare(b.entryName))
  let candidates = ordered
  if (ordered.length > limits.maxEntries) {
    warnings.push(`The archive has ${ordered.length} entries; only the first ${limits.maxEntries} were examined.`)
    candidates = ordered.slice(0, limits.maxEntries)
    partial = true
  }

  let budget = limits.maxTotalBytes
  const entries: SafeZipEntry[] = []
  const seen = new Set<string>()

  for (const entry of candidates) {
    const name = entry.entryName.replace(/\\/g, '/')
    if (!isSafeEntryName(entry.entryName, limits.maxDepth)) {
      skippedUnsafe += 1
      continue
    }
    if (isSymlink(entry.attr)) {
      skippedSymlinks += 1
      continue
    }
    if (seen.has(name)) {
      skippedUnsafe += 1
      continue
    }
    seen.add(name)

    const size = entry.header.size
    const compressedSize = entry.header.compressedSize
    if (!entry.isDirectory) {
      if (size > limits.maxEntryBytes) {
        skippedLarge += 1
        entries.push({
          name, size, compressedSize, isDirectory: false,
          read: () => { throw new ZipLimitError('The entry exceeds the supported size.') },
        })
        continue
      }
      if (size >= limits.ratioCheckBytes && size / Math.max(compressedSize, 1) > limits.maxRatio) {
        skippedRatio += 1
        entries.push({
          name, size, compressedSize, isDirectory: false,
          read: () => { throw new ZipLimitError('The entry has a suspicious compression ratio.') },
        })
        continue
      }
    }

    entries.push({
      name, size, compressedSize, isDirectory: entry.isDirectory,
      read: () => {
        if (size > budget) throw new ZipLimitError('The archive exceeds the decompressed size budget.')
        let data: Buffer
        try {
          data = entry.getData()
        } catch {
          throw new ZipLimitError('An entry could not be decompressed.')
        }
        if (data.length > limits.maxEntryBytes || data.length > budget) {
          throw new ZipLimitError('The archive exceeds the decompressed size budget.')
        }
        budget -= data.length
        return data
      },
    })
  }

  if (skippedUnsafe) warnings.push(`Skipped ${skippedUnsafe} entry(ies) with an unsafe or duplicate path.`)
  if (skippedSymlinks) warnings.push(`Skipped ${skippedSymlinks} symbolic link entry(ies).`)
  if (skippedRatio) warnings.push(`Skipped ${skippedRatio} large entry(ies) with a suspicious compression ratio.`)
  if (skippedLarge) warnings.push(`Skipped ${skippedLarge} entry(ies) larger than the per-entry limit.`)
  if (skippedUnsafe || skippedSymlinks || skippedRatio || skippedLarge) partial = true

  return { entries, warnings, partial }
}
