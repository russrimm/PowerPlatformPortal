import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { resolveModernAgentRequest, EMPTY_MODERN_AGENT_DRAFT } from '@/lib/copilot-studio/modern-agent-defaults'
import { buildModernAgentComponents, buildModernAgentPackage } from '@/lib/copilot-studio/modern-agent-package'
import {
  buildImportSolutionAsyncBody, buildModernAgentSolutionFiles, SolutionPackageError, verifyModernAgentSolution,
  xmlEscape, zipModernAgentSolution, type SolutionPublisher,
} from '@/lib/copilot-studio/modern-agent-solution'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'

// FIXTURES: synthetic environment and publisher. No real tenant, host, or identifier.
const environment = { environmentId: '00000000-0000-0000-0000-000000000001', displayName: 'Fabrikam Labs Sandbox', instanceUrl: 'https://fabrikamlabs.crm.dynamics.com' }
const publisher: SolutionPublisher = { uniqueName: 'FabrikamLabsPublisher', friendlyName: 'Fabrikam Labs', customizationPrefix: 'fbk', optionValuePrefix: 12345 }

function request(overrides: Record<string, string> = {}): ModernAgentRequest {
  const result = resolveModernAgentRequest({
    ...EMPTY_MODERN_AGENT_DRAFT, environmentId: environment.environmentId, displayName: 'Support helper',
    purpose: 'Help Fabrikam Labs staff reset VPN access.', publisherPrefix: 'fbk', ...overrides,
  }, { environments: [environment], signedInName: 'Avery Sample' })
  if (!result.ok) throw new Error(JSON.stringify(result.errors))
  return result.request
}

const full = () => request({
  knowledgeName: 'Help docs', knowledgeUrl: 'https://fabrikam.sharepoint.com/sites/Help/Docs',
  procedureName: 'Reset VPN', procedure: 'Ask who they are, then walk through the reset steps.',
})

describe('modern agent solution package', () => {
  it('creates the pack layout: solution, customizations, bot, configuration, and one folder per component', async () => {
    const files = buildModernAgentSolutionFiles(full(), publisher)
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml', 'bots/fbk_SupportHelper/bot.xml', 'bots/fbk_SupportHelper/configuration.json',
      'botcomponents/fbk_SupportHelper.knowledge.source/botcomponent.xml', 'botcomponents/fbk_SupportHelper.knowledge.source/data',
      'botcomponents/fbk_SupportHelper.skill.procedure/botcomponent.xml', 'botcomponents/fbk_SupportHelper.skill.procedure/data',
      'customizations.xml', 'solution.xml',
    ].sort())
    expect(files['solution.xml']).toContain('<Managed>0</Managed>')
    expect(files['solution.xml']).toContain('<CustomizationPrefix>fbk</CustomizationPrefix>')
    expect(files['bots/fbk_SupportHelper/bot.xml']).toContain('<accesscontrolpolicy>1</accesscontrolpolicy>')
    expect(files['bots/fbk_SupportHelper/bot.xml']).toContain('<template>cliagent-1.0.0</template>')
    expect(JSON.parse(files['bots/fbk_SupportHelper/configuration.json'])).toMatchObject({
      authoringModel: 'CliCopilot', recognizer: { $kind: 'CLICopilotRecognizer' }, agentSettings: { $kind: 'AgentSettings', model: { series: 'GPT5Chat' } },
    })
  })

  it('uses the same component definitions as the downloadable workspace', () => {
    const req = full()
    const files = buildModernAgentSolutionFiles(req, publisher)
    const expected = JSON.parse(buildModernAgentPackage(req).files['expected-package.json']!)
    expect(expected.components).toHaveLength(2)
    for (const component of buildModernAgentComponents(req)) {
      expect(files[`botcomponents/${component.schemaName}/data`]).toBe(component.data)
      expect(expected.components.some((item: { schemaName: string; data: string }) => item.schemaName === component.schemaName && item.data === component.data)).toBe(true)
    }
  })

  it('does not publish, activate, or overwrite anything', () => {
    const body = buildImportSolutionAsyncBody(new Uint8Array([1, 2, 3]), '00000000-0000-4000-8000-000000000002')
    expect(body).toMatchObject({ OverwriteUnmanagedCustomizations: false, PublishWorkflows: false, ImportJobId: '00000000-0000-4000-8000-000000000002' })
    expect(buildModernAgentSolutionFiles(full(), publisher)['bots/fbk_SupportHelper/configuration.json']).not.toMatch(/publishOnImport/i)
  })

  it('escapes names so they stay data in XML', () => {
    expect(xmlEscape(`Q&A <"x"> 'y'`)).toBe('Q&amp;A &lt;&quot;x&quot;&gt; &apos;y&apos;')
    const files = buildModernAgentSolutionFiles(request({ displayName: 'Q&A "helper"' }), publisher)
    expect(files['bots/fbk_QAHelper/bot.xml']).toContain('<name>Q&amp;A &quot;helper&quot;</name>')
  })

  it('contains no secrets, tokens, host names, environment IDs, or the owner', async () => {
    const files = buildModernAgentSolutionFiles(full(), publisher)
    const joined = Object.values(files).join('\n')
    expect(joined).not.toMatch(/Bearer |access_token|client_secret|password=|fabrikamlabs\.crm|00000000-0000-0000-0000-000000000001|Avery Sample/i)
  })

  it('zips deterministically and verifies against the reviewed request', async () => {
    const files = buildModernAgentSolutionFiles(full(), publisher)
    const first = await zipModernAgentSolution(files)
    const second = await zipModernAgentSolution(files)
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true)
    await expect(verifyModernAgentSolution(first, full(), publisher)).resolves.toBeUndefined()
  })

  it('refuses a package that differs from the reviewed request', async () => {
    const bytes = await zipModernAgentSolution(buildModernAgentSolutionFiles(full(), publisher))
    await expect(verifyModernAgentSolution(bytes, request({ displayName: 'Other helper' }), publisher)).rejects.toBeInstanceOf(SolutionPackageError)
    await expect(verifyModernAgentSolution(bytes, full(), { ...publisher, customizationPrefix: 'xyz' })).rejects.toBeInstanceOf(SolutionPackageError)

    const tampered = await JSZip.loadAsync(bytes)
    tampered.file('bots/fbk_SupportHelper/bot.xml', (await tampered.file('bots/fbk_SupportHelper/bot.xml')!.async('string')).replace('<accesscontrolpolicy>1', '<accesscontrolpolicy>0'))
    await expect(verifyModernAgentSolution(await tampered.generateAsync({ type: 'uint8array' }), full(), publisher)).rejects.toBeInstanceOf(SolutionPackageError)

    const extra = await JSZip.loadAsync(bytes)
    extra.file('../escape.txt', 'x')
    extra.file('bots/fbk_SupportHelper/extra.xml', '<x/>')
    await expect(verifyModernAgentSolution(await extra.generateAsync({ type: 'uint8array' }), full(), publisher)).rejects.toBeInstanceOf(SolutionPackageError)
  })

  it('refuses a publisher that does not match the request or is malformed', () => {
    expect(() => buildModernAgentSolutionFiles(full(), { ...publisher, customizationPrefix: 'xyz' })).toThrow(SolutionPackageError)
    expect(() => buildModernAgentSolutionFiles(full(), { ...publisher, uniqueName: 'bad name<>' })).toThrow(SolutionPackageError)
    expect(() => buildModernAgentSolutionFiles(full(), { ...publisher, optionValuePrefix: 5 })).toThrow(SolutionPackageError)
  })

  it('keeps every file name safe, with no traversal, from validated schema names', () => {
    for (const name of Object.keys(buildModernAgentSolutionFiles(full(), publisher))) {
      expect(name).not.toMatch(/\.\.|^\/|\\/)
    }
    expect(() => request({ schemaName: 'fbk_../evil' })).toThrow()
  })
})
