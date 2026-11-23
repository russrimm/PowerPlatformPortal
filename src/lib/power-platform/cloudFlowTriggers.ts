/**
 * Trigger extraction for Power Platform API cloud-flow list items.
 *
 * `GET /powerautomate/environments/{id}/cloudFlows` (2024-10-01) returns flat
 * Dataverse workflow-shaped items: `name` is the display name, `workflowId` is
 * the identifier, and `definition` carries the workflow's `clientdata` column,
 * which is a JSON string shaped `{ properties: { definition: { triggers } } }`.
 * There is no `properties` envelope. The older api.flow.microsoft.com shape
 * (`properties.definition.triggers`) is still accepted so either source works.
 *
 * https://learn.microsoft.com/dotnet/api/microsoft.powerplatform.management.models.cloudflow
 */

type JsonRecord = Record<string, unknown>

export interface CloudFlowTrigger {
  key: string
  trigger: JsonRecord
}

const MAX_ENVELOPE_DEPTH = 4

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Parses a JSON string (also one level of double encoding); objects pass through. */
function parseJsonValue(value: unknown): unknown {
  let current = value
  for (let attempt = 0; attempt < 2 && typeof current === 'string'; attempt += 1) {
    const text = current.trim()
    if (!text) return undefined
    try {
      current = JSON.parse(text)
    } catch {
      return undefined
    }
  }
  return current
}

function normalizeTriggers(triggers: unknown): CloudFlowTrigger[] {
  if (Array.isArray(triggers)) {
    return triggers.flatMap((trigger, index) =>
      isRecord(trigger) ? [{ key: `trigger${index + 1}`, trigger }] : []
    )
  }
  if (isRecord(triggers)) {
    return Object.entries(triggers).flatMap(([key, trigger]) =>
      isRecord(trigger) ? [{ key, trigger }] : []
    )
  }
  return []
}

/**
 * Finds `triggers` in a workflow definition, a `clientdata` envelope
 * (`properties.definition`), or a doubly wrapped variant of either.
 */
function triggersFromContainer(value: unknown, depth = 0): CloudFlowTrigger[] {
  if (depth > MAX_ENVELOPE_DEPTH) return []
  const container = parseJsonValue(value)
  if (!isRecord(container)) return []

  const direct = normalizeTriggers(container.triggers)
  if (direct.length > 0) return direct

  const fromProperties = triggersFromContainer(container.properties, depth + 1)
  if (fromProperties.length > 0) return fromProperties
  return triggersFromContainer(container.definition, depth + 1)
}

/**
 * Returns the triggers recorded for a cloud flow, or an empty array when the
 * list item carries no readable trigger metadata.
 */
export function extractCloudFlowTriggers(flow: unknown): CloudFlowTrigger[] {
  if (!isRecord(flow)) return []
  const properties = parseJsonValue(flow.properties)
  const props = isRecord(properties) ? properties : {}

  const candidates = [
    flow.definition,
    flow.clientdata,
    flow.clientData,
    props.definition,
    props.clientdata,
    props.clientData,
  ]
  for (const candidate of candidates) {
    const triggers = triggersFromContainer(candidate)
    if (triggers.length > 0) return triggers
  }

  // Older list payloads only expose a trigger summary.
  for (const source of [props.definitionSummary, flow.definitionSummary]) {
    const summary = parseJsonValue(source)
    if (isRecord(summary)) {
      const triggers = normalizeTriggers(summary.triggers)
      if (triggers.length > 0) return triggers
    }
  }
  return []
}

function lowerString(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

/** True for the "When an HTTP request is received" trigger (type Request, kind Http). */
export function isHttpRequestTrigger(trigger: unknown): boolean {
  if (!isRecord(trigger)) return false
  return lowerString(trigger.type) === 'request' && lowerString(trigger.kind) === 'http'
}

/**
 * True only when the trigger metadata proves the trigger is not an HTTP request
 * trigger. A missing or empty `type`, or a Request trigger with no readable
 * `kind`, is unknown rather than non-HTTP, so callers must not treat it as a
 * definitive exclusion.
 */
export function isDefinitelyNotHttpTrigger(trigger: unknown): boolean {
  if (!isRecord(trigger)) return false
  const type = lowerString(trigger.type)
  if (!type) return false
  if (type !== 'request') return true
  const kind = lowerString(trigger.kind)
  return !!kind && kind !== 'http'
}

const DATAVERSE_WORKFLOW_STATES: Record<number, string> = {
  0: 'Draft',
  1: 'Activated',
  2: 'Suspended',
}

/** Dataverse workflow `statecode` as a label; provider strings pass through unchanged. */
export function describeWorkflowState(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return DATAVERSE_WORKFLOW_STATES[value] ?? null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    if (/^\d+$/.test(trimmed)) return DATAVERSE_WORKFLOW_STATES[Number(trimmed)] ?? null
    return trimmed
  }
  return null
}
