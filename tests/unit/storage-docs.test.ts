import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { STORE_CATALOG } from '@/lib/storageHealth/stores'
import { STORAGE_REASONS, STORAGE_STATUSES } from '@/lib/storageHealth/types'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8')
const storage = read('docs', 'STORAGE.md')

describe('storage documentation stays in step with the code', () => {
  it('documents every store the health check reports', () => {
    for (const entry of STORE_CATALOG) expect(storage, entry.name).toContain(`**${entry.name}**`)
  })

  it('documents every status and reason code', () => {
    for (const status of STORAGE_STATUSES) expect(storage, status).toContain(`| \`${status}\` |`)
    for (const reason of STORAGE_REASONS) expect(storage, reason).toContain(`| \`${reason}\` |`)
  })

  it('documents the settings, endpoint and procedure an operator needs', () => {
    for (const needle of [
      'PORTAL360_STORAGE_HEALTH_INTERVAL_MIN',
      'PORTAL_STORAGE_HISTORY_DIR',
      'PORTAL360_REQUIRE_REDIS',
      'PORTAL360_REQUIRE_COSMOS',
      'GET /api/admin/storage-health',
      'Microsoft.DocumentDB/databaseAccounts/readMetadata',
      '00000000-0000-0000-0000-000000000002',
      'Restart durability check',
      'Single-writer file stores',
      'operator acceptance',
    ]) expect(storage, needle).toContain(needle)
  })

  it('is linked from the README, the reference and the environment guide', () => {
    expect(read('README.md')).toContain('docs/STORAGE.md')
    expect(read('docs', 'REFERENCE.md')).toContain('STORAGE.md')
    expect(read('docs', 'ENVIRONMENT-VARIABLES.md')).toContain('STORAGE.md')
  })

  it('lists the new settings in .env.example and the environment guide', () => {
    for (const name of ['PORTAL360_STORAGE_HEALTH_INTERVAL_MIN', 'PORTAL_STORAGE_HISTORY_DIR']) {
      expect(read('.env.example'), name).toContain(`${name}=`)
      expect(read('docs', 'ENVIRONMENT-VARIABLES.md'), name).toContain(`\`${name}\``)
    }
  })

  it('keeps the README short and benefit-led', () => {
    expect(read('README.md').split('\n').length).toBeLessThan(90)
  })

  it('uses US English', () => {
    for (const text of [storage, read('docs', 'ENVIRONMENT-VARIABLES.md')]) {
      expect(text).not.toMatch(/\b(behaviour|colour|initialis|organis|recognis|authoris|serialis|centre|catalogue)/i)
    }
  })
})
