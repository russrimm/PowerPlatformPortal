import { describe, expect, it } from 'vitest'

import {
  describeFlowOwner,
  describeFlowOwnerLookupProblem,
  findUsageResourceIdColumn,
  flowOwnerExportValues,
  flowOwnerSortValue,
  ownerForFlow,
  type FlowOwner,
  type FlowOwnerLookup,
} from '@/lib/power-platform/usageFlowOwners'
import { buildCsv } from '@/lib/dataverse/auditExport'

const flowId = '11111111-1111-4111-8111-111111111111'
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

describe('flow owner labels', () => {
  it('gives every state a non-empty label, and only a resolved name a normal tone', () => {
    const states: FlowOwner[] = [
      { state: 'resolved', ownerId, displayName: 'Avery Stone', userPrincipalName: 'avery@example.test', principalType: 'user' },
      { state: 'name-lookup-failed', ownerId },
      { state: 'account-not-found', ownerId },
      { state: 'no-owner' },
      { state: 'flow-not-found' },
      { state: 'lookup-failed' },
      { state: 'no-flow-id' },
    ]

    for (const owner of states) {
      const description = describeFlowOwner(owner)
      expect(description.primary.trim()).not.toBe('')
      expect(description.tone).toBe(owner.state === 'resolved' ? 'normal' : 'warning')
    }
  })

  it('shows a service principal as such and a user with the sign-in name', () => {
    expect(describeFlowOwner({ state: 'resolved', displayName: 'Contoso Flow App', principalType: 'servicePrincipal', ownerId })).toMatchObject({
      primary: 'Contoso Flow App',
      secondary: 'Service principal',
    })
    expect(describeFlowOwner({ state: 'resolved', displayName: 'Avery Stone', userPrincipalName: 'avery@example.test', principalType: 'user' })).toMatchObject({
      primary: 'Avery Stone',
      secondary: 'avery@example.test',
    })
  })

  it('falls back to the sign-in name when a resolved principal has no display name', () => {
    expect(describeFlowOwner({ state: 'resolved', userPrincipalName: 'avery@example.test' }).primary).toBe('avery@example.test')
  })

  it('matches a usage row to its owner case-insensitively and never returns a blank for a missing entry', () => {
    const lookup: FlowOwnerLookup = {
      status: 'complete',
      requested: 1,
      owners: { [flowId]: { state: 'no-owner' } },
    }

    expect(ownerForFlow(lookup, flowId.toUpperCase())).toEqual({ state: 'no-owner' })
    expect(ownerForFlow(lookup, '22222222-2222-4222-8222-222222222222')).toEqual({ state: 'lookup-failed' })
    expect(ownerForFlow(lookup, 'not-a-guid')).toEqual({ state: 'no-flow-id' })
    expect(ownerForFlow(undefined, undefined)).toEqual({ state: 'no-flow-id' })
  })

  it('finds the flow ID column whatever its casing', () => {
    expect(findUsageResourceIdColumn(['TotalActions', 'ResourceId'])).toBe('ResourceId')
    expect(findUsageResourceIdColumn(['resource_id'])).toBe('resource_id')
    expect(findUsageResourceIdColumn(['EnvironmentId'])).toBeNull()
  })

  it('sorts resolved names and groups every fallback after them', () => {
    expect(flowOwnerSortValue({ state: 'resolved', displayName: 'Avery Stone' })).toBe('Avery Stone')
    expect(flowOwnerSortValue({ state: 'account-not-found', ownerId })).toBeNull()
    expect(flowOwnerSortValue({ state: 'no-owner' })).toBeNull()
  })

  it('exports the name, or the fallback wording with the full owner ID, and the sign-in name separately', () => {
    expect(flowOwnerExportValues({ state: 'resolved', displayName: 'Avery Stone', userPrincipalName: 'avery@example.test' })).toEqual({
      name: 'Avery Stone',
      userPrincipalName: 'avery@example.test',
    })
    expect(flowOwnerExportValues({ state: 'account-not-found', ownerId }).name).toBe(`Account not found (owner ID ${ownerId})`)
    expect(flowOwnerExportValues({ state: 'no-owner' })).toEqual({ name: 'No owner recorded', userPrincipalName: '' })
  })

  it('neutralizes a display name that would run as a spreadsheet formula', () => {
    const { name } = flowOwnerExportValues({ state: 'resolved', displayName: '=HYPERLINK("https://example.test")' })

    expect(buildCsv(['FlowOwner'], [[name]]).split('\n')[1]).toMatch(/^"?'=/)
  })

  it('explains a degraded lookup and stays silent for a complete one', () => {
    const base = { requested: 1, owners: {} }

    expect(describeFlowOwnerLookupProblem({ status: 'complete', ...base })).toBeNull()
    expect(describeFlowOwnerLookupProblem(undefined)).toBeNull()
    expect(describeFlowOwnerLookupProblem({ status: 'unavailable', reason: 'inventory-denied', ...base })).toContain('denied access')
    expect(describeFlowOwnerLookupProblem({ status: 'partial', reason: 'directory-reauth-required', consentRequired: true, ...base })).toContain('admin consent')
    expect(describeFlowOwnerLookupProblem({ status: 'partial', reason: 'directory-reauth-required', ...base })).toContain('sign in again')
    expect(describeFlowOwnerLookupProblem({ status: 'unavailable', reason: 'resource-id-missing', ...base })).toContain('no flow ID column')
  })
})
