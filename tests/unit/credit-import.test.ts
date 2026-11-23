import { describe, expect, it } from 'vitest'
import { findEnvironmentCredits, safeParseCreditReportCsv } from '@/lib/power-platform/payg-guardrails/creditImport'

describe('credit report imports', () => {
  it('recognizes the documented resource identifiers and counts distinct agents', () => {
    const result = safeParseCreditReportCsv('EnvironmentID,EnvironmentName,ResourceID,ResourceName,BilledCredits,NonBilledCredits\n' +
      'env-1,Support,agent-1,Assistant,600,25.50\n' +
      'env-1,Support,agent-2,Assistant,600,0\n')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.environments[0]).toMatchObject({ agentCount: 2, totalCredits: 1225.5 })
  })

  it.each(['', 'not-a-number', '1.2.3', '1credit', 'Infinity'])('does not convert invalid billed credits %s to zero', value => {
    const result = safeParseCreditReportCsv(`EnvironmentID,BilledCredits,NonBilledCredits\nenv-1,${value},0\n`)
    expect(result.ok).toBe(false)
  })

  it('requires both credit classifications instead of assuming unreported nonbilled credits are zero', () => {
    expect(safeParseCreditReportCsv('EnvironmentID,BilledCredits\nenv-1,5\n').ok).toBe(false)
  })
  it('rejects ambiguous duplicate credit headers rather than trusting the first quantity', () => {
    expect(safeParseCreditReportCsv('EnvironmentID,BilledCredits,Billed credits,NonBilledCredits\nenv-1,5,500,0\n').ok).toBe(false)
  })

  it('rejects malformed quoting and row widths', () => {
    expect(safeParseCreditReportCsv('EnvironmentID,BilledCredits,NonBilledCredits\n"env-1,1,2').ok).toBe(false)
    expect(safeParseCreditReportCsv('EnvironmentID,BilledCredits,NonBilledCredits\nenv-1,1,2,extra').ok).toBe(false)
  })

  it('does not apply another environment ID by a shared display name', () => {
    expect(findEnvironmentCredits([{
      environmentId: '22222222-2222-4222-8222-222222222222', environmentName: 'Support',
      billedCredits: 5, nonBilledCredits: 0, totalCredits: 5, agentCount: 1,
    }], '11111111-1111-4111-8111-111111111111', 'Support')).toBeNull()
  })
})
