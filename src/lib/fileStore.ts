import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'

/**
 * Shared helpers for the portal's single-writer JSON file stores.
 *
 * Two rules matter more than convenience:
 *
 * 1. A missing file is a new installation and reads as "no data". Any other
 *    failure (permission denied, truncated or invalid JSON) throws a
 *    `FileStoreError`. A caller must never turn an unreadable store into an
 *    empty one: the next write would replace the real data with that empty
 *    copy, and a reader would see "nothing configured" for what is an outage.
 * 2. Writes go to a temporary file that is flushed and then renamed into place,
 *    so a crash cannot leave a truncated store.
 *
 * `FileStoreError` messages never include a path or file contents.
 */

export type FileStoreFailure = 'store_file_unreadable' | 'store_file_invalid'

export class FileStoreError extends Error {
  readonly reason: FileStoreFailure

  constructor(reason: FileStoreFailure) {
    super(reason === 'store_file_invalid' ? 'Stored data is not valid JSON' : 'Stored data could not be read')
    this.name = 'FileStoreError'
    this.reason = reason
  }
}

/** The parsed file, or `undefined` when it does not exist. Throws `FileStoreError` otherwise. */
export async function readJsonFile(file: string): Promise<unknown | undefined> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf-8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined
    throw new FileStoreError('store_file_unreadable')
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new FileStoreError('store_file_invalid')
  }
}

/** Reads a store whose top level must be a JSON object; a missing file is an empty object. */
export async function readJsonObjectFile(file: string): Promise<Record<string, unknown>> {
  const parsed = await readJsonFile(file)
  if (parsed === undefined) return {}
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new FileStoreError('store_file_invalid')
  return parsed as Record<string, unknown>
}

export async function writeJsonFileAtomic(file: string, data: unknown, options: { indent?: number } = {}): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const staging = `${file}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`
  try {
    const handle = await fs.open(staging, 'w')
    try {
      await handle.writeFile(JSON.stringify(data, null, options.indent), 'utf-8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.rename(staging, file)
  } catch (error) {
    await fs.rm(staging, { force: true }).catch(() => undefined)
    throw error
  }
}
