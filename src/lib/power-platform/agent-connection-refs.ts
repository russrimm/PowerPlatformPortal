/**
 * Copilot Studio agent connector extraction.
 *
 * Agents are the one resource type that genuinely needs Dataverse: their
 * connector usage lives in `botcomponents`, not in any admin API. A component's
 * `data` column carries JSON for some component types and YAML for others, and
 * the connector reference appears differently in each, so both shapes are parsed.
 *
 * The extracted logical names are joined against the `connectionreference` table
 * to resolve the actual `connectorid` — the logical name alone is not a connector.
 *
 * Deliberately NOT modelled here: the virtual connectors Copilot Studio exposes
 * for knowledge sources and channels. They are real and classifiable in a data
 * policy, but Microsoft does not publish their connector ids, and guessing ids
 * would produce confident-looking wrong verdicts. Agents are therefore evaluated
 * on the connectors they demonstrably reference.
 * https://learn.microsoft.com/microsoft-copilot-studio/admin-data-loss-prevention
 */

export interface ParsedConnectionRef {
  logicalName: string
  apiName: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/**
 * Extracts connection reference logical names from bot component payloads.
 *
 * Handles two shapes:
 *   - JSON, where `connectionReferences` hangs off the root, `properties` or
 *     `definition.properties`
 *   - YAML, where a step carries `connectionReference: <logicalName>`
 */
export function parseConnectionRefs(
  ...candidates: (string | null | undefined)[]
): ParsedConnectionRef[] {
  const seen = new Set<string>()
  const results: ParsedConnectionRef[] = []

  for (const candidate of candidates) {
    if (!candidate) continue

    let parsed: unknown = null
    try {
      parsed = JSON.parse(candidate)
    } catch {
      // Not JSON — fall through to the YAML scan below.
    }

    if (isRecord(parsed)) {
      const properties = asRecord(parsed.properties)
      const definition = asRecord(parsed.definition)
      const definitionProperties = asRecord(definition?.properties)
      const refs =
        asRecord(properties?.connectionReferences) ||
        asRecord(parsed.connectionReferences) ||
        asRecord(definitionProperties?.connectionReferences) ||
        {}

      for (const [key, value] of Object.entries(refs)) {
        const ref = asRecord(value)
        const connection = asRecord(ref?.connection)
        const api = asRecord(ref?.api)
        const logicalName =
          optionalString(connection?.connectionReferenceLogicalName) ||
          optionalString(ref?.connectionReferenceLogicalName) ||
          null
        const apiName = optionalString(api?.name)
        const dedupKey = logicalName ?? apiName ?? key
        if (seen.has(dedupKey)) continue
        seen.add(dedupKey)
        if (logicalName || apiName) {
          results.push({ logicalName: logicalName ?? apiName ?? key, apiName })
        }
      }
      continue
    }

    // YAML: `connectionReference: <logicalName>`, quoted or bare.
    const yamlPattern = /connectionReference:\s*["']?([\w][\w.-]*)["']?/g
    let match: RegExpExecArray | null
    while ((match = yamlPattern.exec(candidate)) !== null) {
      const logicalName = match[1]
      if (!seen.has(logicalName)) {
        seen.add(logicalName)
        results.push({ logicalName, apiName: null })
      }
    }
  }

  return results
}
