import { z } from 'zod'
import { dataverseUrlSchema } from '@/lib/validators'
import { PowerPlatformEnvironmentIdSchema } from './power-platform-admin'
import { MAX_DISPLAY_NAME_LENGTH, validatePublisherPrefix } from '@/lib/copilot-studio/migration-commands'

// Authoring values verified against microsoft/copilot-studio-plugin, not an
// environment availability catalog. A maker must confirm availability in Studio.
export const MODERN_AGENT_MODELS = [
  { value: 'GPT5Chat', label: 'GPT-5' },
  { value: 'GPT55Chat', label: 'GPT-5.5' },
  { value: 'Sonnet46', label: 'Claude Sonnet 4.6' },
  { value: 'Opus47', label: 'Claude Opus 4.7' },
] as const

export const MODERN_AGENT_LANGUAGES = [
  { value: '1033', label: 'English (United States)' },
  { value: '2057', label: 'English (United Kingdom)' },
  { value: '1036', label: 'French' },
  { value: '1031', label: 'German' },
  { value: '3082', label: 'Spanish' },
  { value: '1046', label: 'Portuguese (Brazil)' },
  { value: '1041', label: 'Japanese' },
] as const

export const MODERN_KNOWLEDGE_SUFFIX = '.knowledge.source'
export const MODERN_PROCEDURE_SUFFIX = '.skill.procedure'
export const MODERN_PACKAGING_WARNING = 'Creation handoff blocked with PAC 2.12.2: its solution ZIP does not include the requested reader access policy. The authored workspace is available, but do not import unless the included preflight passes with compatible tooling.'

// Instructions and names become YAML, JSON and XML values in the created agent, so markup and
// control characters are refused here rather than escaped later.
export const PLAIN_TEXT_ERROR = 'Use plain text only. Remove HTML tags, script links, and control characters.'
const MARKUP = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|<!--|<\?|javascript:|data:text\/html/i
// Tab, line feed, and carriage return are the only control characters allowed.
const hasControlCharacter = (value: string) =>
  Array.from(value).some(char => { const code = char.charCodeAt(0); return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127 })
export const isPlainText = (value: string) => !MARKUP.test(value) && !hasControlCharacter(value)

const requiredText = (max: number) => z.string().trim().min(1, 'This field is required.').max(max).refine(isPlainText, PLAIN_TEXT_ERROR)
const optionalText = (max: number) => z.string().trim().max(max).refine(isPlainText, PLAIN_TEXT_ERROR)

export const ModernAgentEnvironmentSchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  displayName: requiredText(500),
  instanceUrl: dataverseUrlSchema,
})
export type ModernAgentEnvironment = z.infer<typeof ModernAgentEnvironmentSchema>

const sharePointFolder = z.string().trim().max(2000).refine(value => {
  if (!value) return true
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && /^[a-z0-9-]+\.sharepoint\.com$/i.test(url.hostname)
      && !url.port && !url.username && !url.password && !url.search && !url.hash
      && /^\/(?:sites|teams)\/[^/]+\/.+/.test(url.pathname)
  } catch {
    return false
  }
}, 'Use a direct HTTPS SharePoint folder URL under /sites/ or /teams/, without a sharing token, query, or fragment.')

export const ModernAgentRequestSchema = z.object({
  environment: ModernAgentEnvironmentSchema,
  displayName: requiredText(MAX_DISPLAY_NAME_LENGTH),
  publisherPrefix: requiredText(8).superRefine((value, ctx) => {
    const error = validatePublisherPrefix(value)
    if (error) ctx.addIssue({ code: 'custom', message: error })
  }),
  schemaName: requiredText(100).regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Use letters, digits, and underscores, starting with a letter.'),
  owner: requiredText(200),
  purpose: requiredText(1500),
  audience: requiredText(1000),
  instructions: requiredText(6000),
  boundaries: requiredText(2000),
  escalation: requiredText(1000),
  model: z.enum(['GPT5Chat', 'GPT55Chat', 'Sonnet46', 'Opus47']),
  language: z.enum(['1033', '2057', '1036', '1031', '3082', '1046', '1041']),
  knowledgeUrl: sharePointFolder,
  knowledgeName: optionalText(100),
  procedureName: optionalText(100),
  procedure: optionalText(4000),
  integrations: optionalText(3000),
  acceptance: requiredText(3000),
}).strict().superRefine((value, ctx) => {
  if (!value.schemaName.startsWith(`${value.publisherPrefix}_`) ||
      value.schemaName.length <= value.publisherPrefix.length + 1) {
    ctx.addIssue({ code: 'custom', path: ['schemaName'], message: 'Start the schema name with your publisher prefix and an underscore, followed by a unique agent name.' })
  }
  if (value.knowledgeUrl && !value.knowledgeName) {
    ctx.addIssue({ code: 'custom', path: ['knowledgeName'], message: 'Name the SharePoint knowledge source.' })
  }
  if (value.knowledgeName && !value.knowledgeUrl) {
    ctx.addIssue({ code: 'custom', path: ['knowledgeUrl'], message: 'Provide the folder URL or remove the knowledge source name.' })
  }
  if (Boolean(value.procedureName) !== Boolean(value.procedure)) {
    ctx.addIssue({ code: 'custom', path: [value.procedure ? 'procedureName' : 'procedure'], message: 'Provide both a procedure name and its steps, or leave both empty.' })
  }
  const suffixLength = Math.max(value.knowledgeUrl ? MODERN_KNOWLEDGE_SUFFIX.length : 0, value.procedure ? MODERN_PROCEDURE_SUFFIX.length : 0)
  if (value.schemaName.length + suffixLength > 100) {
    ctx.addIssue({ code: 'custom', path: ['schemaName'], message: `Use at most ${100 - suffixLength} characters for the agent schema name to leave room for its component identities.` })
  }
})

export type ModernAgentRequest = z.infer<typeof ModernAgentRequestSchema>
