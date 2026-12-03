import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8')
const workflowFiles = readdirSync(path.join(root, '.github', 'workflows')).filter(file => /\.ya?ml$/.test(file)).sort()

interface WorkflowJob {
  permissions?: Record<string, string>
  env?: Record<string, string>
  steps: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>
}
const workflow = (file: string) => parse(read('.github', 'workflows', file)) as {
  on: Record<string, unknown>
  permissions?: Record<string, string>
  jobs: Record<string, WorkflowJob>
}

describe('clean install and CI', () => {
  it('keeps pnpm-lock.yaml registry-neutral so a fresh install needs no private feed', () => {
    const lockfile = read('pnpm-lock.yaml')
    // Tarball URLs pin a host; without them pnpm uses the configured registry
    // (https://registry.npmjs.org/ by default) and verifies the integrity hash.
    expect(lockfile).not.toMatch(/tarball:/)
    // A `deprecated:` notice is free text from the package author and may link to an
    // issue or pull request; it is metadata, never a place the install fetches from.
    const withoutNotices = lockfile.split(/\r?\n/).filter(line => !/^\s*deprecated:/.test(line)).join('\n')
    expect(withoutNotices).not.toMatch(/https?:\/\//)
    expect(lockfile).toMatch(/resolution: \{integrity: sha(1|512)-/)
  })

  it('runs install, a production audit, typecheck, lint, test and build on pull requests and pushes to main', () => {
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
      'pnpm audit --prod --audit-level=high',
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

describe('GitHub Actions workflows', () => {
  it('pin every third-party action to a full commit SHA with a version comment', () => {
    for (const file of workflowFiles) {
      const uses = read('.github', 'workflows', file).split(/\r?\n/).filter(line => /^\s*(-\s+)?uses:/.test(line))
      expect(uses.length, `${file} uses no actions`).toBeGreaterThan(0)
      for (const line of uses) {
        // owner/repo@<40 hex> # v1.2.3 : Dependabot keeps the SHA and the comment in step.
        expect(line, `${file}: ${line.trim()}`)
          .toMatch(/uses:\s+[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+\s*$/)
      }
    }
  })

  it('never use pull_request_target or secrets', () => {
    for (const file of workflowFiles) {
      const parsed = workflow(file)
      expect(Object.keys(parsed.on), file).not.toContain('pull_request_target')
      expect(JSON.stringify(parsed), file).not.toContain('secrets.')
    }
  })

  it('never leave the checkout token in the repository, because no job pushes', () => {
    for (const file of workflowFiles) {
      const checkouts = Object.values(workflow(file).jobs)
        .flatMap(job => job.steps)
        .filter(step => step.uses?.startsWith('actions/checkout@'))
      expect(checkouts.length, `${file} has no checkout`).toBeGreaterThan(0)
      for (const step of checkouts) expect(step.with?.['persist-credentials'], file).toBe(false)
    }
  })

  it('never put event data into a shell step or use attacker-controlled event fields', () => {
    const untrusted = /github\.(head_ref|event\.(pull_request\.(title|body|head\.|user)|head_commit|commits|issue\.(title|body)|comment|review|workflow_run\.(head_branch|head_commit)))/
    for (const file of workflowFiles) {
      for (const job of Object.values(workflow(file).jobs)) {
        for (const step of job.steps) expect(step.run ?? '', `${file}: a run step contains an expression`).not.toContain('${{')
      }
      const withoutComments = read('.github', 'workflows', file).split(/\r?\n/).filter(line => !/^\s*#/.test(line)).join('\n')
      expect(withoutComments, file).not.toMatch(untrusted)
    }
  })

  it('grant only the permissions each workflow needs, at the workflow level', () => {
    const expected: Record<string, Record<string, string>> = {
      'ci.yml': { contents: 'read' },
      'pages.yml': { contents: 'read', pages: 'write', 'id-token': 'write' },
      'redis-integration.yml': { contents: 'read' },
      'secret-scan.yml': { contents: 'read' },
    }
    expect(workflowFiles).toEqual(Object.keys(expected).sort())
    for (const file of workflowFiles) {
      const parsed = workflow(file)
      expect(parsed.permissions, file).toEqual(expected[file])
      for (const job of Object.values(parsed.jobs)) expect(job.permissions, file).toBeUndefined()
    }
  })

  it('keep the public page workflow limited to publishing the assembled _site folder', () => {
    const pages = workflow('pages.yml')
    expect(Object.keys(pages.on).sort()).toEqual(['push', 'workflow_dispatch'])
    const steps = Object.values(pages.jobs)[0].steps
    expect(steps.filter(step => step.uses?.startsWith('actions/upload-pages-artifact@')).map(step => step.with?.path))
      .toEqual(['_site'])
    expect(steps.some(step => step.uses?.startsWith('actions/deploy-pages@'))).toBe(true)
  })
})

describe('secret scan workflow', () => {
  const scan = workflow('secret-scan.yml')
  const job = Object.values(scan.jobs)[0]
  const text = read('.github', 'workflows', 'secret-scan.yml')

  it('runs on pull requests and pushes to main with a full history checkout and no stored credentials', () => {
    expect(Object.keys(scan.on).sort()).toEqual(['pull_request', 'push'])
    const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'))
    expect(checkout?.with).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false })
  })

  it('installs a pinned gitleaks release and verifies its checksum before running it', () => {
    expect(job.env?.GITLEAKS_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(job.env?.GITLEAKS_SHA256).toMatch(/^[0-9a-f]{64}$/)
    expect(text).toContain('https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/')
    expect(text.indexOf('sha256sum --check')).toBeGreaterThan(text.indexOf('curl '))
    expect(text.indexOf('sha256sum --check')).toBeLessThan(text.indexOf('tar '))
  })

  it('scans the full history with the repository config and redacts anything it finds', () => {
    const scanCommand = job.steps.flatMap(step => (step.run ? [step.run] : [])).find(run => run.includes(' git '))
    expect(scanCommand).toContain('--config .gitleaks.toml')
    expect(scanCommand).toContain('--redact')
    expect(scanCommand).toContain('--exit-code 1')
  })
})
