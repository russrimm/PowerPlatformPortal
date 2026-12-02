import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8')

describe('clean install and CI', () => {
  it('keeps pnpm-lock.yaml registry-neutral so a fresh install needs no private feed', () => {
    const lockfile = read('pnpm-lock.yaml')
    // Tarball URLs pin a host; without them pnpm uses the configured registry
    // (https://registry.npmjs.org/ by default) and verifies the integrity hash.
    expect(lockfile).not.toMatch(/tarball:/)
    expect(lockfile).not.toMatch(/https?:\/\//)
    expect(lockfile).toMatch(/resolution: \{integrity: sha(1|512)-/)
  })

  it('runs install, typecheck, lint, test and build on pull requests and pushes to main', () => {
    const workflow = parse(read('.github', 'workflows', 'ci.yml'))
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push'])
    expect(workflow.on.push.branches).toEqual(['main'])
    expect(workflow.permissions).toEqual({ contents: 'read' })

    const steps = Object.values<{ steps: Array<{ run?: string; uses?: string; with?: Record<string, string> }> }>(
      workflow.jobs,
    ).flatMap(job => job.steps)
    const commands = steps.flatMap(step => (step.run ? [step.run.trim()] : []))
    expect(commands).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm typecheck',
      'pnpm lint',
      'pnpm test',
      'pnpm build',
    ])

    const setupNode = steps.find(step => step.uses?.startsWith('actions/setup-node@'))
    expect(setupNode?.with?.['node-version-file']).toBe('.nvmrc')
    // pnpm comes from package.json "packageManager", so the action must not pin a second version.
    expect(steps.find(step => step.uses?.startsWith('pnpm/action-setup@'))?.with?.version).toBeUndefined()
  })

  it('uses no secrets', () => {
    const workflow = parse(read('.github', 'workflows', 'ci.yml'))
    expect(JSON.stringify(workflow)).not.toContain('secrets.')
  })
})

describe('Redis integration workflow', () => {
  const workflow = parse(read('.github', 'workflows', 'redis-integration.yml'))
  const job = Object.values<{
    services: Record<string, { image: string; ports: string[] }>
    env: Record<string, string>
    steps: Array<{ run?: string; uses?: string; with?: Record<string, unknown> }>
  }>(workflow.jobs)[0]

  it('has least-privilege permissions, uses no secrets and does not run with elevated triggers', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push'])
    expect(JSON.stringify(workflow)).not.toContain('secrets.')
  })

  it('runs against a Redis service container pinned to a version tag, on the runner loopback', () => {
    expect(job.services.redis.image).toMatch(/^redis:\d+(\.\d+)*(-alpine)?$/)
    expect(job.services.redis.ports).toEqual(['6379:6379'])
    expect(job.env.PORTAL360_TEST_REDIS_URL).toBe('redis://localhost:6379')
    expect(job.env.PORTAL360_REQUIRE_REDIS_INTEGRATION).toBe('1')
  })

  it('installs from the lockfile and runs only the integration test', () => {
    expect(job.steps.flatMap(step => (step.run ? [step.run.trim()] : []))).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm exec vitest run tests/unit/redis-integration.test.ts',
    ])
  })

  it('pins the same action versions as the main CI workflow', () => {
    const ci = parse(read('.github', 'workflows', 'ci.yml'))
    const uses = (steps: Array<{ uses?: string }>) => steps.flatMap(step => (step.uses ? [step.uses] : [])).sort()
    const ciSteps = Object.values<{ steps: Array<{ uses?: string }> }>(ci.jobs).flatMap(entry => entry.steps)
    expect(uses(job.steps)).toEqual(uses(ciSteps))
  })
})
