import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkerError } from './config'

export async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()
    || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
    throw new WorkerError('unsafe_storage')
  }
}

export async function readRegularFile(path: string, maxBytes: number): Promise<Buffer> {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes || stat.nlink !== 1) {
    throw new WorkerError('invalid_file')
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await file.stat()
    if (!actual.isFile() || actual.size > maxBytes || actual.ino !== stat.ino || actual.dev !== stat.dev) {
      throw new WorkerError('invalid_file')
    }
    const bytes = Buffer.alloc(Math.min(maxBytes + 1, actual.size + 1))
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== actual.size) throw new WorkerError('invalid_file')
    return bytes.subarray(0, bytesRead)
  } finally { await file.close() }
}

export async function atomicWrite(path: string, content: string | Buffer) {
  const pending = join(dirname(path), `.pending-${randomUUID()}`)
  try {
    const file = await open(pending, 'wx', 0o600)
    try {
      await file.writeFile(content)
      await file.sync()
    } finally { await file.close() }
    // Windows scanners can briefly deny replacement of a recently written file.
    // Keep the destination intact and retry only the atomic rename.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(pending, path)
        break
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(String(code)) || attempt >= 4) {
          throw error
        }
        await delay(25 * (attempt + 1))
      }
    }
    if (process.platform !== 'win32') {
      const directory = await open(dirname(path), 'r')
      try { await directory.sync() } finally { await directory.close() }
    }
  } finally { await rm(pending, { force: true }) }
}
