import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PUBLISHER_PREFIX, EMPTY_MODERN_AGENT_DRAFT, LEGACY_MODERN_AGENT_FORM, MODERN_AGENT_QUESTIONS,
  deriveSchemaName, languageForLocale, previewModernAgentDefaults, resolveModernAgentRequest, summarizeQuestions,
  type ModernAgentDraft,
} from '@/lib/copilot-studio/modern-agent-defaults'
import { buildModernAgentPackage } from '@/lib/copilot-studio/modern-agent-package'
import type { ModernAgentEnvironment } from '@/lib/schemas/modern-agent-request'

// FIXTURE: a synthetic environment, never a real tenant value.
const environment: ModernAgentEnvironment = {
  environmentId: '00000000-0000-0000-0000-000000000001',
  displayName: 'Fabrikam Labs Sandbox',
  instanceUrl: 'https://fabrikamlabs.crm.dynamics.com',
}
const context = { environments: [environment], signedInName: 'Avery Sample' }
const draft = (overrides: Partial<ModernAgentDraft> = {}): ModernAgentDraft => ({
  ...EMPTY_MODERN_AGENT_DRAFT, environmentId: environment.environmentId, displayName: 'Support helper',
  purpose: 'Help Fabrikam Labs staff reset their VPN access.', ...overrides,
})

describe('modern agent questions', () => {
  it('asks far fewer questions than the single-page form did', () => {
    const summary = summarizeQuestions()
    expect(LEGACY_MODERN_AGENT_FORM).toEqual({ inputs: 18, required: 13, requiredFreeText: 10 })
    expect(summary).toEqual({ inputs: 20, visibleByDefault: 4, requiredTyped: 2, advanced: 16 })
    expect(summary.requiredTyped).toBeLessThan(LEGACY_MODERN_AGENT_FORM.requiredFreeText)
    expect(summary.visibleByDefault).toBeLessThan(LEGACY_MODERN_AGENT_FORM.inputs)
  })

  it('keeps every capability of the old form reachable', () => {
    const names = MODERN_AGENT_QUESTIONS.map(question => question.name)
    for (const name of ['owner', 'publisherPrefix', 'schemaName', 'model', 'language', 'audience', 'instructions', 'boundaries',
      'escalation', 'acceptance', 'knowledgeName', 'knowledgeUrl', 'procedureName', 'procedure', 'integrations'] as const) {
      expect(names).toContain(name)
    }
  })
})

describe('resolveModernAgentRequest', () => {
  it('builds a complete valid request from a name, a purpose, and an environment', () => {
    const result = resolveModernAgentRequest(draft(), context)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.request).toMatchObject({
      displayName: 'Support helper', publisherPrefix: DEFAULT_PUBLISHER_PREFIX, schemaName: 'new_SupportHelper',
      owner: 'Avery Sample', model: 'GPT5Chat', language: '1033', knowledgeUrl: '', procedure: '',
    })
    expect(result.request.instructions).toContain('Help Fabrikam Labs staff reset their VPN access.')
    expect(result.request.boundaries).toMatch(/passwords/i)
    expect([...result.derived].sort()).toEqual(['acceptance', 'audience', 'boundaries', 'escalation', 'instructions', 'language',
      'model', 'owner', 'publisherPrefix', 'schemaName'])
  })

  it('uses the environment publisher prefix and the browser language once known', () => {
    const result = resolveModernAgentRequest(draft(), { ...context, environmentPublisherPrefix: 'fbk', locale: 'fr-FR' })
    expect(result.ok && result.request).toMatchObject({ publisherPrefix: 'fbk', schemaName: 'fbk_SupportHelper', language: '1036' })
  })

  it('lets every derived value be overridden and no longer reports it as derived', () => {
    const result = resolveModernAgentRequest(draft({ owner: 'Fabrikam IT', model: 'Sonnet46', publisherPrefix: 'fbk', schemaName: 'fbk_VpnHelp' }), context)
    expect(result.ok && result.request).toMatchObject({ owner: 'Fabrikam IT', model: 'Sonnet46', schemaName: 'fbk_VpnHelp' })
    expect(result.ok && result.derived.has('owner')).toBe(false)
  })

  it('applies the preset and tone to the defaults', () => {
    const support = resolveModernAgentRequest(draft({ preset: 'support', tone: 'concise' }), context)
    expect(support.ok && support.request.instructions).toMatch(/one step at a time/i)
    expect(support.ok && support.request.instructions).toMatch(/short and direct/i)
    const knowledge = resolveModernAgentRequest(draft({ preset: 'knowledge' }), context)
    expect(knowledge.ok && knowledge.request.boundaries).toMatch(/never invent/i)
  })

  it('reports only what is truly required, in plain language', () => {
    const result = resolveModernAgentRequest({ ...EMPTY_MODERN_AGENT_DRAFT }, context)
    expect(result).toEqual({
      ok: false,
      errors: { environmentId: 'Choose the environment where the agent will be created.', displayName: 'This field is required.', purpose: 'This field is required.' },
    })
  })

  it('rejects a name longer than the supported limit and markup in any text field', () => {
    expect(resolveModernAgentRequest(draft({ displayName: 'x'.repeat(31) }), context)).toMatchObject({ ok: false, errors: { displayName: expect.any(String) } })
    const markup = resolveModernAgentRequest(draft({ instructions: 'Say <script>alert(1)</script> first.' }), context)
    expect(markup).toMatchObject({ ok: false, errors: { instructions: expect.stringMatching(/plain text/i) } })
    expect(resolveModernAgentRequest(draft({ purpose: 'Open javascript:alert(1)' }), context).ok).toBe(false)
    expect(resolveModernAgentRequest(draft({ purpose: 'Compare 3 < 5 and 5 > 3 in answers.' }), context).ok).toBe(true)
  })

  it('requires a named knowledge source when a folder is given, and a SharePoint folder URL', () => {
    expect(resolveModernAgentRequest(draft({ knowledgeUrl: 'https://fabrikam.sharepoint.com/sites/Help/Docs' }), context))
      .toMatchObject({ ok: false, errors: { knowledgeName: expect.any(String) } })
    expect(resolveModernAgentRequest(draft({ knowledgeName: 'Help docs', knowledgeUrl: 'https://attacker.example/x' }), context))
      .toMatchObject({ ok: false, errors: { knowledgeUrl: expect.any(String) } })
  })

  it('produces a request the existing workspace builder accepts unchanged', () => {
    const result = resolveModernAgentRequest(draft({ knowledgeName: 'Help docs', knowledgeUrl: 'https://fabrikam.sharepoint.com/sites/Help/Docs' }), context)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const bundle = buildModernAgentPackage(result.request)
    expect(bundle.files['workspace/settings.mcs.yml']).toContain('cliagent-1.0.0')
    expect(Object.keys(bundle.files)).toContain('workspace/capabilities/knowledge/new_SupportHelper.knowledge.source.mcs.yml')
  })
})

describe('deriveSchemaName and languageForLocale', () => {
  it.each([
    ['new', 'Support helper', 'new_SupportHelper'],
    ['fbk', '  hr / benefits Q&A!! ', 'fbk_HrBenefitsQA'],
    ['fbk', '!!!', 'fbk_Agent'],
    ['new', '9 lives', 'new_9Lives'],
  ])('derives %s + %s', (prefix, name, expected) => {
    expect(deriveSchemaName(prefix, name)).toBe(expected)
  })

  it('never exceeds the room reserved for component identities', () => {
    expect(deriveSchemaName('fbk', 'a'.repeat(200)).length).toBeLessThanOrEqual(80)
  })

  it('maps browser locales to supported languages and falls back to US English', () => {
    expect(languageForLocale('en-GB')).toBe('2057')
    expect(languageForLocale('de-AT')).toBe('1031')
    expect(languageForLocale('pt-BR')).toBe('1046')
    expect(languageForLocale('sv-SE')).toBe('1033')
    expect(languageForLocale(undefined)).toBe('1033')
  })
})

describe('previewModernAgentDefaults', () => {
  it('shows exactly the values the request will use when a field is left empty', () => {
    const base = draft({ preset: 'support', tone: 'formal' })
    const preview = previewModernAgentDefaults(base, { signedInName: 'Avery Sample', environmentPublisherPrefix: 'fbk' })
    const result = resolveModernAgentRequest(base, { ...context, environmentPublisherPrefix: 'fbk' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    for (const field of ['audience', 'instructions', 'boundaries', 'escalation', 'acceptance', 'schemaName', 'publisherPrefix', 'owner', 'model', 'language'] as const) {
      expect(preview[field], field).toBe(result.request[field])
    }
  })

  it('works before anything is typed and stays quiet for invalid text', () => {
    expect(previewModernAgentDefaults(draft({ displayName: '', purpose: '' }), {}).schemaName).toBe('new_YourAgent')
    expect(previewModernAgentDefaults(draft({ purpose: 'Open <script>x</script>' }), {})).toEqual({})
  })
})
