import type { ExtractedConnRef } from '../types/botTypes'

/**
 * Translate bot component type codes to readable names.
 * Source: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/botcomponent
 * componenttype (Edm.Int32) — complete official value set:
 */
export const COMPONENT_TYPE_LABELS: Record<number, string> = {
  0:  'Topic',
  1:  'Skill',
  2:  'Bot Variable',
  3:  'Bot Entity',
  4:  'Dialog',
  5:  'Trigger',
  6:  'Language Understanding',
  7:  'Language Generation',
  8:  'Dialog Schema',
  9:  'Topic (V2)',
  10: 'Bot Translations (V2)',
  11: 'Bot Entity (V2)',
  12: 'Bot Variable (V2)',
  13: 'Skill (V2)',
  14: 'Bot File Attachment',
  15: 'Custom GPT',
  16: 'Knowledge Source',
  17: 'External Trigger',
  18: 'Copilot Settings',
  19: 'Test Case',
  20: 'Custom Metric Definition',
}

export function translateComponentType(componentType?: number, formattedValue?: string): string {
  if (formattedValue && formattedValue !== String(componentType)) {
    return formattedValue
  }
  if (componentType !== undefined && COMPONENT_TYPE_LABELS[componentType] !== undefined) {
    return COMPONENT_TYPE_LABELS[componentType]
  }
  return componentType !== undefined ? `Unknown (${componentType})` : 'Unknown'
}

// ─── Bot (agent) field enum translators ──────────────────────────────────────
// Source: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/bot

/** bot.authenticationmode */
export const AUTH_MODE_LABELS: Record<number, string> = {
  0: 'Unspecified',
  1: 'No authentication',
  2: 'Integrated (Teams / Power Apps)',
  3: 'Custom Entra ID',
  4: 'Generic OAuth2',
}
export function translateAuthMode(value?: number | null): string {
  if (value == null) return '—'
  return AUTH_MODE_LABELS[value] ?? `Unknown (${value})`
}

/** bot.authenticationtrigger — when the auth challenge fires */
export const AUTH_TRIGGER_LABELS: Record<number, string> = {
  0: 'As needed',
  1: 'Always (on entry)',
}
export function translateAuthTrigger(value?: number | null): string {
  if (value == null) return '—'
  return AUTH_TRIGGER_LABELS[value] ?? `Unknown (${value})`
}

/** bot.accesscontrolpolicy — who may interact with the bot */
export const ACCESS_CONTROL_LABELS: Record<number, string> = {
  0: 'Any user',
  1: 'Copilot readers',
  2: 'Security group members',
  3: 'Any user (multi-tenant)',
}
export function translateAccessControl(value?: number | null): string {
  if (value == null) return '—'
  return ACCESS_CONTROL_LABELS[value] ?? `Unknown (${value})`
}

/** bot.runtimeprovider */
export const RUNTIME_PROVIDER_LABELS: Record<number, string> = {
  0: 'Power Virtual Agents',
  1: 'Nuance Mix Shell',
}
export function translateRuntimeProvider(value?: number | null): string {
  if (value == null) return '—'
  return RUNTIME_PROVIDER_LABELS[value] ?? `Unknown (${value})`
}

/** bot.statuscode — provisioning state */
export const BOT_STATUS_CODE_LABELS: Record<number, string> = {
  1: 'Provisioned',
  2: 'Deprovisioned',
  3: 'Provisioning',
  4: 'Provision Failed',
  5: 'Missing License',
}
export function translateBotStatusCode(value?: number | null): string {
  if (value == null) return '—'
  return BOT_STATUS_CODE_LABELS[value] ?? `Unknown (${value})`
}

/**
 * Translate LCID codes to language names.
 * Source: botcomponent.language field (Edm.Int32) official value set.
 */
export const LANGUAGE_LCID_LABELS: Record<number, string> = {
  1025: 'Arabic',
  1028: 'Chinese (Traditional)',
  1029: 'Czech',
  1030: 'Danish',
  1031: 'German',
  1032: 'Greek',
  1033: 'English',
  1034: 'Spanish',
  1035: 'Finnish',
  1036: 'French',
  1037: 'Hebrew',
  1040: 'Italian',
  1041: 'Japanese',
  1042: 'Korean',
  1043: 'Dutch',
  1044: 'Norwegian',
  1045: 'Polish',
  1046: 'Portuguese (Brazilian)',
  1049: 'Russian',
  1053: 'Swedish',
  1054: 'Thai',
  1055: 'Turkish',
  1057: 'Indonesian',
  1081: 'Hindi',
  2052: 'Chinese (Simplified)',
  2057: 'English (United Kingdom)',
  2070: 'Portuguese (Portugal)',
  3081: 'English (Australia)',
  3084: 'French (Canada)',
  21514: 'Spanish (United States)',
}

export function translateLanguage(lcid?: number | string | null): string {
  if (lcid == null) return ''
  const num = typeof lcid === 'string' ? parseInt(lcid, 10) : lcid
  return LANGUAGE_LCID_LABELS[num] ?? String(lcid)
}

/** Translate YAML field names to friendly labels. */
export function translateYamlKey(key: string): string {
  const translations: Record<string, string> = {
    instructions: 'Instructions',
    conversationStarters: 'Conversation Starters',
    description: 'Description',
    name: 'Name',
    displayName: 'Display Name',
    kind: 'Kind',
    languageModel: 'Language Model',
    model: 'Model',
    modelNameHint: 'Model Used',
    modelDisplayName: 'Model Used',
    modelName: 'Model Used',
    deploymentName: 'Deployment Name',
    modelId: 'Model ID',
    temperature: 'Temperature',
    topP: 'Top P',
    maxTokens: 'Max Tokens',
    frequencyPenalty: 'Frequency Penalty',
    presencePenalty: 'Presence Penalty',
    stopSequences: 'Stop Sequences',
    systemMessage: 'System Message',
    examples: 'Examples',
    capabilities: 'Capabilities',
    actions: 'Actions',
    triggers: 'Triggers',
    functions: 'Functions',
    schema: 'Schema',
    properties: 'Properties',
    parameters: 'Parameters',
    responseFormat: 'Response Format',
    contentPolicy: 'Content Policy',
    moderationLevel: 'Moderation Level',
    webBrowsing: 'Web Browsing',
    web_browsing: 'Web Browsing',
    codeInterpreter: 'Code Interpreter',
    code_interpreter: 'Code Interpreter',
  }
  if (translations[key]) return translations[key]
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (str) => str.toUpperCase())
    .trim()
}

/**
 * Parse GPT Component Metadata from YAML content.
 * Handles both top-level and nested (one level of indentation) key: value pairs.
 */
export function parseGptMetadata(content: string): Record<string, any> | null {
  if (!content || !content.includes('GptComponentMetadata')) {
    return null
  }

  const metadata: Record<string, any> = {}

  const MODEL_KEYS = new Set([
    'modelnamehint',
    'modeldisplayname',
    'modelname',
    'deploymentname',
    'modelid',
    'model',
    'languagemodel',
  ])

  try {
    // Pre-pass: extract any model key anywhere in the content (handles nested YAML)
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('-') || trimmed.startsWith('#')) continue
      const ci = trimmed.indexOf(':')
      if (ci === -1) continue
      const rawKey = trimmed.substring(0, ci).trim()
      const val = trimmed.substring(ci + 1).trim()
      if (MODEL_KEYS.has(rawKey.toLowerCase()) && val && !metadata[rawKey]) {
        metadata[rawKey] = val
      }
    }

    const lines = content.split('\n')
    let currentKey: string | null = null
    let currentValue: string[] = []
    let inListItem = false
    let inConversationStarters = false
    let conversationStartersItems: string[] = []

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const trimmed = line.trim()

      if (!trimmed) continue

      if (trimmed.includes(':') && !trimmed.startsWith('-')) {
        if (currentKey && currentKey !== 'conversationStarters') {
          const joinedValue = currentValue.join('\n').trim()
          if (joinedValue) metadata[currentKey] = joinedValue
        }

        const colonIndex = trimmed.indexOf(':')
        const newKey = trimmed.substring(0, colonIndex).trim()
        const value = trimmed.substring(colonIndex + 1).trim()

        if (newKey === 'kind') {
          currentKey = null
          continue
        }

        if (newKey === 'conversationStarters') {
          if (inConversationStarters && conversationStartersItems.length > 0) {
            metadata['conversationStarters'] = conversationStartersItems.join('\n\n')
          }
          inConversationStarters = true
          conversationStartersItems = []
          currentKey = 'conversationStarters'
          currentValue = []
          inListItem = false
          continue
        }

        if (inConversationStarters && newKey !== 'title' && newKey !== 'text') {
          if (conversationStartersItems.length > 0) {
            metadata['conversationStarters'] = conversationStartersItems.join('\n\n')
          }
          inConversationStarters = false
          conversationStartersItems = []
        }

        if (inConversationStarters && (newKey === 'title' || newKey === 'text')) {
          if (newKey === 'title') {
            conversationStartersItems.push(`Title: ${value}`)
          } else if (newKey === 'text') {
            if (conversationStartersItems.length > 0) {
              conversationStartersItems[conversationStartersItems.length - 1] += `\n${value}`
            } else {
              conversationStartersItems.push(value)
            }
          }
          currentKey = null
          currentValue = []
          continue
        }

        currentKey = newKey
        currentValue = value ? [value] : []
        inListItem = false
      } else if (trimmed.startsWith('-') && currentKey) {
        const item = trimmed.substring(1).trim()
        if (item) {
          if (inConversationStarters) continue
          currentValue.push(item)
          inListItem = true
        }
      } else if (currentKey && (inListItem || currentValue.length === 0)) {
        currentValue.push(trimmed)
      }
    }

    if (currentKey && currentKey !== 'conversationStarters') {
      const joinedValue = currentValue.join('\n').trim()
      if (joinedValue) metadata[currentKey] = joinedValue
    }

    if (inConversationStarters && conversationStartersItems.length > 0) {
      metadata['conversationStarters'] = conversationStartersItems.join('\n\n')
    }
  } catch (error) {
    console.error('Failed to parse GPT metadata:', error)
    return null
  }

  return Object.keys(metadata).length > 0 ? metadata : null
}

/**
 * Parses JSON/YAML content and extracts Adaptive Card JSON schemas.
 * Supports multiple formats: direct AdaptiveCard objects, Bot Framework attachments,
 * nested structures, and YAML-embedded JSON.
 */
export function parseYAMLForAdaptiveCards(content: string): any[] {
  const cards: any[] = []

  try {
    try {
      const json = JSON.parse(content)

      if (json.type === 'AdaptiveCard') {
        cards.push(json)
        return cards
      }

      if (json.attachments && Array.isArray(json.attachments)) {
        json.attachments.forEach((attachment: any) => {
          if (
            attachment.contentType === 'application/vnd.microsoft.card.adaptive' &&
            attachment.content?.type === 'AdaptiveCard'
          ) {
            cards.push(attachment.content)
          }
        })
      }

      if (json.kind === 'AdaptiveCardPrompt' && json.card?.type === 'AdaptiveCard') {
        cards.push(json.card)
      }

      if (json.card?.type === 'AdaptiveCard') cards.push(json.card)
      if (json.adaptiveCard?.type === 'AdaptiveCard') cards.push(json.adaptiveCard)
      if (json.template?.type === 'AdaptiveCard') cards.push(json.template)

      if (cards.length === 0) {
        findAdaptiveCards(json, cards)
      }
    } catch {
      // Not valid JSON — try to extract JSON blocks from YAML/text content
      if (
        content.includes('type: AdaptiveCard') ||
        content.includes('"type":"AdaptiveCard"') ||
        content.includes("'type':'AdaptiveCard'")
      ) {
        const potentialObjects = extractJsonObjects(content)
        potentialObjects.forEach((objStr) => {
          try {
            const parsed = JSON.parse(objStr)
            if (parsed.type === 'AdaptiveCard' && parsed.body) {
              cards.push(parsed)
            }
          } catch {
            // skip invalid JSON
          }
        })
      }
    }
  } catch (error) {
    console.error('Failed to parse content for adaptive cards:', error)
  }

  return cards
}

function findAdaptiveCards(obj: any, cards: any[]): void {
  if (obj && typeof obj === 'object') {
    if (obj.type === 'AdaptiveCard' && obj.body) {
      if (!cards.some((c) => JSON.stringify(c) === JSON.stringify(obj))) {
        cards.push(obj)
      }
    }
    Object.values(obj).forEach((value) => {
      if (value && typeof value === 'object') findAdaptiveCards(value, cards)
    })
  }
}

function extractJsonObjects(text: string): string[] {
  const objects: string[] = []
  let depth = 0
  let start = -1

  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      if (depth === 0) start = i
      depth++
    } else if (text[i] === '}') {
      depth--
      if (depth === 0 && start !== -1) {
        objects.push(text.substring(start, i + 1))
        start = -1
      }
    }
  }

  return objects
}

/**
 * Extract connection reference info from a component's data/content JSON.
 * Returns both the Dataverse logical name AND the api.name (connector identifier).
 */
export function extractConnectionRefLogicalNames(
  ...candidates: (string | undefined | null)[]
): ExtractedConnRef[] {
  const seen = new Set<string>()
  const results: ExtractedConnRef[] = []

  for (const candidate of candidates) {
    if (!candidate) continue
    let parsed: any
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }

    const refs: Record<string, any> =
      parsed?.properties?.connectionReferences ||
      parsed?.connectionReferences ||
      parsed?.definition?.properties?.connectionReferences ||
      {}

    for (const [key, val] of Object.entries(refs)) {
      const logicalName: string | null =
        (val as any)?.connection?.connectionReferenceLogicalName ||
        (val as any)?.connectionReferenceLogicalName ||
        null
      const apiName: string | null = (val as any)?.api?.name ?? null

      const dedupKey = logicalName ?? apiName ?? key
      if (seen.has(dedupKey)) continue
      seen.add(dedupKey)

      if (logicalName || apiName) {
        results.push({ logicalName: logicalName ?? (apiName ?? key), apiName })
      }
    }
  }
  return results
}
