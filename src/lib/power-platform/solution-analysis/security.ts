import 'server-only'
import type {
  EnvironmentVariableSummary,
  SecurityFinding,
  SolutionExtraction,
} from './types'

/**
 * Deterministic security scan of a solution export.
 *
 * Runs before any AI call so that critical findings are grounded in evidence
 * rather than model inference, and so the report still names real problems when
 * the AI step is unavailable.
 */

/** Parameter names that must never carry a non-empty default value. */
const SECRET_NAME_PATTERN =
  /secret|password|passwd|pwd|apikey|api_key|token|credential|connectionstring|sas|privatekey/i

/** Names that suggest an identifier which should be an environment variable. */
const IDENTIFIER_NAME_PATTERN = /client|tenant|app|subscription|resource/i

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Azure client secrets: long, high-entropy, and drawn from a known alphabet. */
const CLIENT_SECRET_PATTERN = /^[A-Za-z0-9~._-]{32,}$/

/** Redacts a value so evidence never leaks the credential itself. */
function redact(value: string): string {
  if (value.length <= 8) return '[value present]'
  return `${value.slice(0, 4)}…${value.slice(-2)} (${value.length} chars)`
}

function fileLabel(path: string): string {
  const parts = path.split('/')
  return parts.length > 2 ? parts.slice(-2).join('/') : path
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Pulls `definition.parameters` from either workflow JSON shape. */
function getWorkflowParameters(parsed: unknown): Record<string, unknown> {
  const root = asRecord(parsed)
  if (!root) return {}
  const properties = asRecord(root.properties)
  const definition =
    asRecord(properties?.definition) ?? asRecord(root.definition) ?? asRecord(root)
  return asRecord(definition?.parameters) ?? {}
}

/** Pulls connection references from either workflow JSON shape. */
function getConnectionReferences(parsed: unknown): Record<string, unknown> {
  const root = asRecord(parsed)
  if (!root) return {}
  const properties = asRecord(root.properties)
  return (
    asRecord(properties?.connectionReferences) ?? asRecord(root.connectionReferences) ?? {}
  )
}

/** Recursively collects `http://` URLs from a JSON value. */
function collectInsecureUrls(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 12 || out.size >= 25) return
  if (typeof value === 'string') {
    const matches = value.match(/http:\/\/[^\s"'<>)]+/gi)
    for (const match of matches ?? []) {
      if (/^http:\/\/(localhost|127\.0\.0\.1|schemas\.|www\.w3\.org)/i.test(match)) continue
      out.add(match)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectInsecureUrls(item, out, depth + 1)
    return
  }
  const record = asRecord(value)
  if (!record) return
  for (const item of Object.values(record)) collectInsecureUrls(item, out, depth + 1)
}

/** A JSON Web Token embedded as a literal. */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g

/** An `Authorization: Bearer …` value with a literal credential. */
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi

/** Assignments such as `const clientSecret = "…"` in web resource scripts. */
const ASSIGNMENT_PATTERN =
  /\b([A-Za-z_$][\w$]*)\s*[:=]\s*["'`]([^"'`\n]{8,})["'`]/g

/**
 * True when a value is a real literal rather than a Logic Apps expression or a
 * placeholder.
 *
 * `@{parameters('x')}`, `@parameters('x')`, and templated `#{token}#` values all
 * resolve at runtime and are not secrets in the export.
 */
function isLiteralValue(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length < 8) return false
  if (trimmed.startsWith('@')) return false
  if (/^[#$]\{.*\}#?$/.test(trimmed)) return false
  if (/^\**$/.test(trimmed)) return false
  if (/^(null|undefined|true|false|none|empty|changeme|placeholder|xxx+)$/i.test(trimmed)) return false
  return true
}

/**
 * Walks a workflow definition for secret-named keys holding literal values.
 *
 * Parameter defaults are only one place credentials appear. In practice they are
 * far more often inline in action inputs — an `Authorization` header, a
 * `password` in a request body, or an `apiKey` query parameter — none of which
 * the parameter scan sees.
 */
function collectInlineSecrets(
  value: unknown,
  out: Map<string, string>,
  trail: string[] = [],
  depth = 0,
): void {
  if (depth > 14 || out.size >= 25) return

  if (Array.isArray(value)) {
    for (const item of value) collectInlineSecrets(item, out, trail, depth + 1)
    return
  }

  const record = asRecord(value)
  if (!record) return

  for (const [key, child] of Object.entries(record)) {
    const path = [...trail, key]

    if (typeof child === 'string') {
      if (SECRET_NAME_PATTERN.test(key) && isLiteralValue(child)) {
        out.set(path.join('.'), child)
        continue
      }
      // Tokens are recognizable regardless of the key they hang off.
      const token = child.match(JWT_PATTERN)?.[0] ?? child.match(BEARER_PATTERN)?.[0]
      if (token) out.set(path.join('.'), token)
      continue
    }

    collectInlineSecrets(child, out, path, depth + 1)
  }
}

/**
 * Scans the solution for exposed secrets and weak configuration.
 *
 * @param extraction Result of {@link import('./extract').extractSolution}.
 * @param environmentVariables Parsed environment variable definitions.
 */
export function scanSecurity(
  extraction: SolutionExtraction,
  environmentVariables: EnvironmentVariableSummary[],
): SecurityFinding[] {
  const findings: SecurityFinding[] = []

  for (const [path, content] of Object.entries(extraction.json.contents)) {
    const lower = path.toLowerCase()
    const isWorkflow =
      lower.includes('workflow') || lower.endsWith('definition.json') || lower.includes('/flows/')
    if (!isWorkflow) continue

    const parsed = safeJsonParse(content)
    if (!parsed) continue

    for (const [name, rawConfig] of Object.entries(getWorkflowParameters(parsed))) {
      const config = asRecord(rawConfig)
      const defaultValue = config?.defaultValue
      if (typeof defaultValue !== 'string' || defaultValue.length === 0) continue

      if (SECRET_NAME_PATTERN.test(name)) {
        findings.push({
          severity: 'critical',
          category: 'exposed-secret',
          file: fileLabel(path),
          subject: name,
          detail:
            'Secret-named workflow parameter ships with a default value, so the credential travels inside the solution export. Rotate it, clear the default, and source it from an environment variable backed by Key Vault.',
          preview: redact(defaultValue),
        })
        continue
      }

      if (CLIENT_SECRET_PATTERN.test(defaultValue) && !GUID_PATTERN.test(defaultValue)) {
        findings.push({
          severity: 'critical',
          category: 'exposed-secret',
          file: fileLabel(path),
          subject: name,
          detail:
            'Workflow parameter default matches the shape of an Azure client secret. Treat it as compromised, rotate it, and move it to a secret-store environment variable.',
          preview: redact(defaultValue),
        })
        continue
      }

      if (GUID_PATTERN.test(defaultValue) && IDENTIFIER_NAME_PATTERN.test(name)) {
        findings.push({
          severity: 'medium',
          category: 'hardcoded-credential',
          file: fileLabel(path),
          subject: name,
          detail:
            'Hardcoded identifier (client, tenant, app, or subscription GUID) pins this flow to one environment. Move it to an environment variable so the solution deploys cleanly across environments.',
          preview: defaultValue,
        })
      }
    }

    for (const [key, rawReference] of Object.entries(getConnectionReferences(parsed))) {
      const reference = asRecord(rawReference)
      if (!reference) continue

      const api = asRecord(reference.api)
      const apiName = typeof api?.name === 'string' ? api.name : 'unknown connector'

      if (reference.runtimeSource === 'embedded') {
        findings.push({
          severity: 'high',
          category: 'connection-configuration',
          file: fileLabel(path),
          subject: `${key} (${apiName})`,
          detail:
            'Connection uses an embedded runtime source, which stores credentials in the solution and does not move between environments. Switch to a connection reference.',
        })
      }

      const connection = asRecord(reference.connection)
      if (!connection?.connectionReferenceLogicalName) {
        findings.push({
          severity: 'medium',
          category: 'connection-configuration',
          file: fileLabel(path),
          subject: `${key} (${apiName})`,
          detail:
            'Connection is missing a connection reference logical name, so importing this solution into another environment will fail or require manual rebinding.',
        })
      }
    }

    const insecureUrls = new Set<string>()
    collectInsecureUrls(parsed, insecureUrls)
    for (const url of [...insecureUrls].slice(0, 5)) {
      findings.push({
        severity: 'high',
        category: 'insecure-endpoint',
        file: fileLabel(path),
        subject: url,
        detail: 'Cleartext HTTP endpoint. Traffic and any bearer token on it are interceptable; use HTTPS.',
      })
    }

    const inlineSecrets = new Map<string, string>()
    collectInlineSecrets(parsed, inlineSecrets)
    for (const [location, value] of [...inlineSecrets].slice(0, 10)) {
      findings.push({
        severity: 'critical',
        category: 'exposed-secret',
        file: fileLabel(path),
        subject: location,
        detail:
          'Credential is hard-coded directly in the flow definition, so it ships inside the solution export and is visible to anyone who can read it. Treat it as compromised, rotate it, and reference it through a secret-store environment variable or a connection reference.',
        preview: redact(value),
      })
    }
  }

  // Web resources ship as solution content, so a secret in a script is exported
  // with the solution and served to every browser that loads the resource.
  for (const [path, content] of Object.entries(extraction.text.contents)) {
    if (!/\.(js|ts|html?|config|resx|txt|ya?ml)$/i.test(path)) continue

    const seen = new Set<string>()
    for (const match of content.matchAll(ASSIGNMENT_PATTERN)) {
      const [, name, value] = match
      if (!SECRET_NAME_PATTERN.test(name)) continue
      if (!isLiteralValue(value) || seen.has(name)) continue
      seen.add(name)
      findings.push({
        severity: 'critical',
        category: 'exposed-secret',
        file: fileLabel(path),
        subject: name,
        detail:
          'Web resource assigns a credential to a literal value. Web resources are downloaded by the browser, so this secret is readable by every user of the app. Rotate it and move the call server-side.',
        preview: redact(value),
      })
      if (seen.size >= 5) break
    }

    const token = content.match(JWT_PATTERN)?.[0] ?? content.match(BEARER_PATTERN)?.[0]
    if (token) {
      findings.push({
        severity: 'critical',
        category: 'exposed-secret',
        file: fileLabel(path),
        subject: 'embedded bearer token',
        detail:
          'Web resource contains what looks like a bearer token or JWT. Treat it as compromised and rotate it.',
        preview: redact(token),
      })
    }
  }

  for (const variable of environmentVariables) {
    if (SECRET_NAME_PATTERN.test(variable.schemaName) && !variable.isSecret) {
      findings.push({
        severity: 'high',
        category: 'weak-secret-storage',
        file: 'environmentvariabledefinitions',
        subject: variable.schemaName,
        detail:
          'Environment variable name indicates a secret but secretstore is not set, so the value is stored and displayed as plain text. Recreate it as a secret-store variable bound to Key Vault.',
      })
    }

    if (variable.isSecret && variable.hasDefaultValue) {
      findings.push({
        severity: 'critical',
        category: 'exposed-secret',
        file: 'environmentvariabledefinitions',
        subject: variable.schemaName,
        detail:
          'Secret environment variable carries a default value, which is exported with the solution. Clear the default and set the value per environment.',
      })
    }
  }

  return findings
}
