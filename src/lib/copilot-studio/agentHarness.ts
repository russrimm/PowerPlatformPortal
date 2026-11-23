export interface AgentHarnessSource {
  harness?: unknown
  isCLIAgent?: unknown
  model?: unknown
  createdIn?: unknown
}

export interface ResolvedAgentHarness {
  value: string
  derived: boolean
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isTrue(value: unknown): boolean {
  if (value === true || value === 1) return true
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    return normalized === 'true' || normalized === '1'
  }
  return false
}

/**
 * Microsoft documents `properties.harness`, but its sample queries note the
 * field is not yet returned. Prefer the reported value; otherwise derive it from
 * isCLIAgent, model, and createdIn as the documented sample query does, and
 * flag the result as derived so it is never presented as reported data.
 * https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-agent-inventory
 * https://learn.microsoft.com/en-us/power-platform/admin/inventory-sample-queries
 */
export function resolveAgentHarness(source: AgentHarnessSource): ResolvedAgentHarness {
  const reported = toText(source.harness)
  if (reported) return { value: reported, derived: false }

  if (isTrue(source.isCLIAgent)) return { value: 'GitHub Copilot', derived: true }

  const model = toText(source.model).toLowerCase()
  const createdIn = toText(source.createdIn).toLowerCase()
  if (model === 'microsoft 365 copilot' || createdIn === 'microsoft 365 copilot agent builder') {
    return { value: 'Copilot Chat', derived: true }
  }
  return { value: 'Standard', derived: true }
}

export function formatAgentHarness(harness: ResolvedAgentHarness | null | undefined): string | null {
  if (!harness) return null
  return harness.derived ? `${harness.value} (derived)` : harness.value
}
