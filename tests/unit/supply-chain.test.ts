import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8')
const workflowFiles = readdirSync(path.join(root, '.github', 'workflows')).filter(file => /\.ya?ml$/.test(file))

describe('gitleaks configuration', () => {
  const toml = read('.gitleaks.toml')

  it('extends the default rules rather than replacing them', () => {
    expect(toml).toMatch(/^\[extend\]\s*\r?\nuseDefault = true/m)
  })

  it('allows only narrow, explained false positives: never a whole directory or an unscoped pattern', () => {
    const blocks = toml.split(/^\[\[allowlists\]\]/m).slice(1)
    expect(blocks.length).toBeGreaterThan(0)
    for (const block of blocks) {
      expect(block).toMatch(/^description = ".{20,}"/m)
      expect(block).toMatch(/^targetRules = \["[\w-]+"\]/m)
      expect(block).toMatch(/^condition = "AND"/m)
      // One exact file, anchored, so the exemption cannot spread to a path that merely contains it.
      expect(block).toMatch(/^paths = \['''\^[\w/\\.-]+\$'''\]/m)
      expect(block).toMatch(/^regexTarget = "line"/m)
      expect(block).toMatch(/^regexes = \[/m)
    }
  })
})

describe('Dependabot configuration', () => {
  const config = parse(read('.github', 'dependabot.yml')) as {
    version: number
    updates: Array<{
      'package-ecosystem': string
      directory: string
      schedule: { interval: string }
      'open-pull-requests-limit': number
      cooldown?: { 'default-days'?: number }
      groups?: Record<string, { 'update-types'?: string[]; patterns?: string[] }>
      labels?: string[]
    }>
  }
  const ecosystems = config.updates.map(update => update['package-ecosystem'])

  it('enables exactly the ecosystems this repository has manifests for', () => {
    expect(config.version).toBe(2)
    // pnpm projects use the "npm" ecosystem: Dependabot reads pnpm-lock.yaml through it.
    expect([...ecosystems].sort()).toEqual(['github-actions', 'npm'])
    expect(existsSync(path.join(root, 'package.json'))).toBe(true)
    expect(existsSync(path.join(root, 'pnpm-lock.yaml'))).toBe(true)
    expect(workflowFiles.length).toBeGreaterThan(0)
    for (const update of config.updates) expect(update.directory).toBe('/')
  })

  it('checks weekly, caps open pull requests, delays brand-new releases and groups minor and patch updates', () => {
    for (const update of config.updates) {
      expect(update.schedule.interval, update['package-ecosystem']).toBe('weekly')
      expect(update['open-pull-requests-limit']).toBeGreaterThanOrEqual(1)
      expect(update['open-pull-requests-limit']).toBeLessThanOrEqual(10)
      expect(update.cooldown?.['default-days'], update['package-ecosystem']).toBeGreaterThanOrEqual(3)
      const group = Object.values(update.groups ?? {})[0]
      expect(group?.patterns, update['package-ecosystem']).toEqual(['*'])
      expect([...(group?.['update-types'] ?? [])].sort()).toEqual(['minor', 'patch'])
    }
  })

  it('only applies labels that already exist in the repository', () => {
    const existing = ['accessibility', 'bug', 'documentation', 'duplicate', 'enhancement', 'good first issue',
      'help wanted', 'invalid', 'question', 'wontfix']
    for (const update of config.updates) {
      for (const label of update.labels ?? []) expect(existing, label).toContain(label)
    }
  })
})

describe('ignored files', () => {
  const ignored = (file: string) => {
    try {
      execFileSync('git', ['check-ignore', '--no-index', '--quiet', file], { cwd: root })
      return true
    } catch {
      return false
    }
  }

  it('keeps environment files, build output and logs out of git, but not .env.example', () => {
    for (const file of [
      '.env', '.env.local', '.env.production', '.env.staging', '.env.development.local',
      '.next/server/app.js', '.next-production-check/build.txt', '.next-local-dev.log', 'anything.log',
    ]) expect(ignored(file), file).toBe(true)
    expect(ignored('.env.example')).toBe(false)
  })
})
