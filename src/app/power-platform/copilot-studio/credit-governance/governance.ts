import type { CopilotCreditAllocationRules } from '@/lib/power-platform/copilotCreditAllocations'

export type EnforcementRules = CopilotCreditAllocationRules

export interface Environment {
  name: string
  properties?: { displayName?: string }
}

export interface Agent {
  botid: string
  name: string
  environmentId: string
  environmentDisplayName: string
  isCLIAgent: boolean | null
  ownerDisplayName: string | null
  createdon?: string
}

export interface Allocation {
  allocated: number
  available: number | null
  /** Credits the environment drew automatically from tenant capacity, when reported. */
  autoAllocated?: number | null
  unit: string | null
  enforcementRules: EnforcementRules
  enforcementRulesFromUpstream?: boolean
  /** The write was accepted, but the confirmation read failed. */
  readBackFailed?: boolean
}

export const defaultRules: EnforcementRules = {
  alert: true,
  tenantPool: false,
}

export const enforcementRules = [
  { key: 'alert', label: 'Notify administrators', description: 'Send notifications as capacity is approached or exhausted.' },
  { key: 'tenantPool', label: 'Use available tenant capacity', description: 'Draw from unallocated tenant capacity after this allocation is exhausted.' },
] as const

export function editableRules(rules: Partial<EnforcementRules> | undefined): EnforcementRules {
  return {
    alert: rules?.alert ?? defaultRules.alert,
    tenantPool: rules?.tenantPool ?? defaultRules.tenantPool,
  }
}

export const creditFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

export function environmentIdFor(environment: Environment): string {
  return environment.name.split('/').pop() ?? environment.name
}

export async function readError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
    return body.error === 'reauth_required' ? 'Sign in again to restore access, then retry.' : body.error
  }
  return `Request failed with HTTP ${response.status}. Retry the request.`
}

export async function fetchGovernance<T>(url: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<T>
}
