import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const page = readFileSync(
  path.resolve(import.meta.dirname, '..', '..', 'src', 'app', 'power-platform', 'grant-spn-bulk', 'page.tsx'),
  'utf8',
)

describe('bulk service principal grant page', () => {
  it('ships no pre-filled application ID: the operator must enter the one they intend to grant', () => {
    const guids = [...page.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)].map(match => match[0])
    expect(guids.filter(guid => guid !== '00000000-0000-0000-0000-000000000000')).toEqual([])
    expect(page).toMatch(/useState<string>\(''\)/)
    expect(page).toContain('placeholder="00000000-0000-0000-0000-000000000000"')
  })

  it('keeps the grant buttons disabled and the bulk run refused until the ID is a valid GUID', () => {
    expect(page).toContain('!GUID_REGEX.test(spnAppId)')
    expect(page).toContain('Service principal Application ID must be a valid GUID')
  })
})
