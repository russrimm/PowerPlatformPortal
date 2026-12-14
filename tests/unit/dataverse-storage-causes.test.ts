import { describe, expect, it } from 'vitest'

import {
  buildCauseSummaries,
  CAUSES,
  classifyTable,
  getCause,
  OTHER_CAUSE_ID,
  type StorageTableRow,
} from '@/lib/power-platform/dataverseStorageCauses'

const row = (name: string, total: number, extra: Partial<StorageTableRow> = {}): StorageTableRow => ({
  name,
  displayName: name,
  database: total,
  file: 0,
  log: 0,
  total,
  recordCount: null,
  isCustom: false,
  ...extra,
})

describe('classifyTable', () => {
  it.each([
    ['audit', 'audit-logs'],
    ['plugintracelog', 'plugin-trace-logs'],
    ['asyncoperation', 'system-jobs'],
    ['workflowlog', 'workflow-logs'],
    ['flowrun', 'flow-run-history'],
    ['flowlog', 'flow-run-history'],
    ['bulkdeletefailure', 'bulk-delete-history'],
    ['activitymimeattachment', 'email-attachments'],
    ['annotation', 'notes'],
    ['conversationtranscript', 'copilot-transcripts'],
    ['importjob', 'import-history'],
    ['msdyn_solutionhistory', 'import-history'],
    ['tracelog', 'server-side-sync'],
  ])('puts %s under %s', (table, cause) => {
    expect(classifyTable(table)).toBe(cause)
  })

  it('matches licensing rows that arrive in mixed case', () => {
    expect(classifyTable('AsyncOperation')).toBe('system-jobs')
    expect(classifyTable(' Audit ')).toBe('audit-logs')
  })

  it('keeps unknown and custom tables under Other', () => {
    expect(classifyTable('account')).toBe(OTHER_CAUSE_ID)
    expect(classifyTable('new_widgetlog')).toBe(OTHER_CAUSE_ID)
  })
})

describe('cause registry', () => {
  it('has unique ids and never lists a table under two causes', () => {
    const ids = CAUSES.map((cause) => cause.id)
    expect(new Set(ids).size).toBe(ids.length)
    const tables = CAUSES.flatMap((cause) => cause.tables)
    expect(new Set(tables).size).toBe(tables.length)
  })

  it('explains every cause and links only to Microsoft Learn', () => {
    for (const cause of [...CAUSES, getCause(OTHER_CAUSE_ID)!]) {
      expect(cause.summary.length, cause.id).toBeGreaterThan(20)
      expect(cause.action.length, cause.id).toBeGreaterThan(20)
      expect(cause.learnUrl, cause.id).toMatch(/^https:\/\/learn\.microsoft\.com\//)
    }
  })

  it('points flow run history at retention, not deletion', () => {
    expect(getCause('flow-run-history')?.action).toMatch(/retention/i)
  })
})

describe('buildCauseSummaries', () => {
  const tables = [
    row('asyncoperation', 600),
    row('audit', 300, { log: 300, database: 0 }),
    row('annotation', 60, { file: 60, database: 0 }),
    row('new_widget', 30, { isCustom: true }),
    row('account', 10),
  ]

  it('ranks causes by size with shares that add up', () => {
    const summaries = buildCauseSummaries(tables, 'MB')
    expect(summaries.map((s) => s.id)).toEqual(['system-jobs', 'audit-logs', 'notes', OTHER_CAUSE_ID])
    expect(summaries[0].share).toBeCloseTo(0.6)
    expect(summaries.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1)
  })

  it('groups unknown tables under Other, flags custom tables, and keeps the raw names', () => {
    const other = buildCauseSummaries(tables, 'MB').find((s) => s.id === OTHER_CAUSE_ID)!
    expect(other.hasCustomTables).toBe(true)
    expect(other.tableCount).toBe(2)
    expect(other.topTables.map((t) => t.name)).toEqual(['new_widget', 'account'])
  })

  it('sums database, file, and log separately per cause', () => {
    const audit = buildCauseSummaries(tables, 'MB').find((s) => s.id === 'audit-logs')!
    expect(audit).toMatchObject({ database: 0, file: 0, log: 300 })
  })

  it('ranks by row count and labels the unit when megabytes are unavailable', () => {
    const rows = [
      row('asyncoperation', 0, { recordCount: 10 }),
      row('plugintracelog', 0, { recordCount: 5000 }),
    ]
    const summaries = buildCauseSummaries(rows, 'records')
    expect(summaries.map((s) => s.id)).toEqual(['plugin-trace-logs', 'system-jobs'])
    expect(summaries.every((s) => s.unit === 'records')).toBe(true)
    expect(summaries[0].size).toBe(5000)
  })

  it('returns nothing, not a fabricated cause, for an empty table list', () => {
    expect(buildCauseSummaries([], 'MB')).toEqual([])
  })
})
