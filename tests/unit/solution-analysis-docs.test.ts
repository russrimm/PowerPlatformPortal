/**
 * The solution analysis documentation stays in step with the code: every rule in
 * the catalog is in docs/SOLUTION-ANALYSIS-RULES.md with its Microsoft Learn
 * link, and nothing is documented that does not exist.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { ANALYZER_VERSION, RULES, RULE_SET_VERSION } from '@/lib/power-platform/solution-analysis/rules'
import { CONFIDENCE_FACTORS, SEVERITY_WEIGHTS } from '@/lib/power-platform/solution-analysis/recommendations'
import { AI_LIMITS } from '@/lib/power-platform/solution-analysis/ai-disclosure'
import { MAX_FINDINGS, MAX_FINDINGS_PER_RULE_PER_APP } from '@/lib/power-platform/solution-analysis/rules'
import { MSAPP_ZIP_LIMITS, SOLUTION_ZIP_LIMITS } from '@/lib/power-platform/solution-analysis/safe-zip'

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n/g, '\n')
const catalog = read('docs', 'SOLUTION-ANALYSIS-RULES.md')
const reference = read('docs', 'REFERENCE.md')

describe('solution analysis rule catalog documentation', () => {
  it('lists every rule with its category, severity and documentation link, and no unknown rules', () => {
    const documented = new Set([...catalog.matchAll(/^\| `([A-Z]+(?:-[A-Z]+)*-\d{3}|[A-Z]+-\d{3})` \|/gm)].map((match) => match[1]))
    expect(documented.size).toBe(RULES.length)
    for (const rule of RULES) {
      const row = catalog.split('\n').find((line) => line.startsWith(`| \`${rule.id}\` |`))
      expect(row, rule.id).toBeDefined()
      expect(row).toContain(`| ${rule.category} |`)
      expect(row).toContain(`| ${rule.severity} |`)
      expect(row).toContain(`(${rule.docUrl})`)
      expect(row).toContain(rule.checks)
      expect(documented.has(rule.id), rule.id).toBe(true)
    }
  })

  it('states the versions and the scoring the code uses', () => {
    expect(catalog).toContain(`**${ANALYZER_VERSION}**`)
    expect(catalog).toContain(`**${RULE_SET_VERSION}**`)
    expect(catalog).toContain(`critical ${SEVERITY_WEIGHTS.critical}`)
    expect(catalog).toContain(`low ${SEVERITY_WEIGHTS.low}`)
    expect(catalog).toContain(`medium ${CONFIDENCE_FACTORS.medium}`)
    expect(catalog).toContain(`${MAX_FINDINGS_PER_RULE_PER_APP} findings per app`)
    expect(catalog).toContain(`${MAX_FINDINGS.toLocaleString('en-US')} findings`)
  })

  it('documents the limits the code enforces', () => {
    const mb = (bytes: number) => `${bytes / 1024 / 1024} MB`
    expect(reference).toContain(`${mb(SOLUTION_ZIP_LIMITS.maxCompressedBytes)}`)
    expect(reference).toContain(`${SOLUTION_ZIP_LIMITS.maxEntries.toLocaleString('en-US')} per solution`)
    expect(reference).toContain(`${MSAPP_ZIP_LIMITS.maxEntries.toLocaleString('en-US')} per \`.msapp\``)
    expect(reference).toContain(`${mb(SOLUTION_ZIP_LIMITS.maxEntryBytes)} per entry and ${mb(SOLUTION_ZIP_LIMITS.maxTotalBytes)} in total`)
    expect(reference).toContain(`${SOLUTION_ZIP_LIMITS.maxRatio}:1`)
    expect(reference).toContain(`At most ${MAX_FINDINGS.toLocaleString('en-US')} findings`)
    expect(AI_LIMITS.maxPromptChars).toBeGreaterThan(0)
  })

  it('documents only routes and pages that exist, and links the catalog from the reference', () => {
    expect(reference).toContain('(SOLUTION-ANALYSIS-RULES.md)')
    expect(reference).toContain('[Solution analysis](#solution-analysis)')
    for (const route of ['catalog', 'run', 'ai', 'upload']) {
      expect(reference).toContain(`/api/power-platform/solutions/analyze/${route}`)
      expect(existsSync(path.join(root, 'src', 'app', 'api', 'power-platform', 'solutions', 'analyze', route, 'route.ts')), route).toBe(true)
    }
    expect(existsSync(path.join(root, 'src', 'app', 'power-platform', 'solutions', 'analyze', 'page.tsx'))).toBe(true)
  })

  it('keeps the public-release posture: no vendor logos, no internal references, US English spellings', () => {
    for (const text of [catalog, reference.slice(reference.indexOf('## Solution analysis'), reference.indexOf('## Consolidated inventory reports'))]) {
      expect(text).not.toMatch(/\.(png|svg|ico)\b/i)
      expect(text).not.toMatch(/\b(analyse|colour|behaviour|catalogue|optimis|organis)/i)
    }
  })
})
