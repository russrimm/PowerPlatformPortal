import JSZip from 'jszip'
import { XMLParser } from 'fast-xml-parser'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import { isPlainText } from '@/lib/schemas/modern-agent-request'
import { buildModernAgentComponents, buildModernAgentInstructions } from './modern-agent-package'

/**
 * The importable solution that the "Create automatically" option sends to
 * Dataverse. It has the layout of the package that `pac copilot pack` writes
 * for a CLI-authored agent (a `bots/<schema>` folder with bot.xml and
 * configuration.json, and one `botcomponents/<schema>` folder per component),
 * so the manual and automatic paths create the same agent from the same
 * reviewed request. Everything here is plain text derived from a validated
 * ModernAgentRequest: no secrets, GUIDs, connections, or tenant bindings.
 */

export const MODERN_AGENT_TEMPLATE = 'cliagent-1.0.0'
export const SOLUTION_VERSION = '1.0.0.0'
export const MAX_SOLUTION_BYTES = 2 * 1024 * 1024
const MAX_ENTRY_BYTES = 512 * 1024
const MAX_ENTRIES = 40
// Pins zip timestamps so the same request always produces the same bytes.
const ZIP_DATE = new Date(Date.UTC(2025, 0, 1))

export interface SolutionPublisher {
  uniqueName: string
  friendlyName: string
  customizationPrefix: string
  optionValuePrefix: number
}

export class SolutionPackageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SolutionPackageError'
  }
}

const XSI = 'http://www.w3.org/2001/XMLSchema-instance'

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function assertPublisher(publisher: SolutionPublisher, request: ModernAgentRequest) {
  const ok =
    /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(publisher.uniqueName) &&
    publisher.friendlyName.length > 0 && publisher.friendlyName.length <= 256 && isPlainText(publisher.friendlyName) &&
    /^[A-Za-z][A-Za-z0-9]{1,7}$/.test(publisher.customizationPrefix) &&
    Number.isInteger(publisher.optionValuePrefix) && publisher.optionValuePrefix >= 10000 && publisher.optionValuePrefix <= 99999 &&
    publisher.customizationPrefix === request.publisherPrefix
  if (!ok) throw new SolutionPackageError('The publisher does not match the reviewed request.')
}

function address(number: number): string {
  return `<Address><AddressNumber>${number}</AddressNumber><AddressTypeCode xsi:nil="true"></AddressTypeCode><City xsi:nil="true"></City><County xsi:nil="true"></County><Country xsi:nil="true"></Country><Fax xsi:nil="true"></Fax><FreightTermsCode xsi:nil="true"></FreightTermsCode><ImportSequenceNumber xsi:nil="true"></ImportSequenceNumber><Latitude xsi:nil="true"></Latitude><Line1 xsi:nil="true"></Line1><Line2 xsi:nil="true"></Line2><Line3 xsi:nil="true"></Line3><Longitude xsi:nil="true"></Longitude><Name xsi:nil="true"></Name><PostalCode xsi:nil="true"></PostalCode><PostOfficeBox xsi:nil="true"></PostOfficeBox><PrimaryContactName xsi:nil="true"></PrimaryContactName><ShippingMethodCode xsi:nil="true"></ShippingMethodCode><StateOrProvince xsi:nil="true"></StateOrProvince><Telephone1 xsi:nil="true"></Telephone1><Telephone2 xsi:nil="true"></Telephone2><Telephone3 xsi:nil="true"></Telephone3><TimeZoneRuleVersionNumber xsi:nil="true"></TimeZoneRuleVersionNumber><UPSZone xsi:nil="true"></UPSZone><UTCOffset xsi:nil="true"></UTCOffset><UTCConversionTimeZoneCode xsi:nil="true"></UTCConversionTimeZoneCode></Address>`
}

function solutionXml(request: ModernAgentRequest, publisher: SolutionPublisher): string {
  const name = xmlEscape(request.displayName)
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<ImportExportXml version="9.2.0.0" SolutionPackageVersion="9.2" languagecode="1033" generatedBy="CrmLive" xmlns:xsi="${XSI}">`,
    '<SolutionManifest>',
    `<UniqueName>${xmlEscape(request.schemaName)}</UniqueName>`,
    `<LocalizedNames><LocalizedName description="${name}" languagecode="1033" /></LocalizedNames>`,
    '<Descriptions />',
    `<Version>${SOLUTION_VERSION}</Version>`,
    '<Managed>0</Managed>',
    '<Publisher>',
    `<UniqueName>${xmlEscape(publisher.uniqueName)}</UniqueName>`,
    `<LocalizedNames><LocalizedName description="${xmlEscape(publisher.friendlyName)}" languagecode="1033" /></LocalizedNames>`,
    '<Descriptions />',
    '<EMailAddress xsi:nil="true"></EMailAddress>',
    '<SupportingWebsiteUrl xsi:nil="true"></SupportingWebsiteUrl>',
    `<CustomizationPrefix>${xmlEscape(publisher.customizationPrefix)}</CustomizationPrefix>`,
    `<CustomizationOptionValuePrefix>${publisher.optionValuePrefix}</CustomizationOptionValuePrefix>`,
    `<Addresses>${address(1)}${address(2)}</Addresses>`,
    '</Publisher>',
    '<RootComponents />',
    '<MissingDependencies />',
    '</SolutionManifest>',
    '</ImportExportXml>',
  ].join('')
}

const CUSTOMIZATIONS_XML =
  `<?xml version="1.0" encoding="utf-8"?><ImportExportXml xmlns:xsi="${XSI}"><Entities></Entities><Roles></Roles><Workflows></Workflows><FieldSecurityProfiles></FieldSecurityProfiles><Templates /><EntityMaps /><EntityRelationships /><OrganizationSettings /><optionsets /><CustomControls /><EntityDataProviders /><Languages><Language>1033</Language></Languages></ImportExportXml>`

/** The `configuration` column of the agent: the CLI-authored (modern) harness, model and instructions. */
export function buildModernAgentConfiguration(request: ModernAgentRequest) {
  return {
    $kind: 'BotConfiguration',
    authoringModel: 'CliCopilot',
    recognizer: { $kind: 'CLICopilotRecognizer' },
    agentSettings: {
      $kind: 'AgentSettings',
      model: { series: request.model },
      instructions: { segments: [{ $kind: 'StaticSegment', value: buildModernAgentInstructions(request) }] },
    },
  }
}

function botXml(request: ModernAgentRequest): string {
  return [
    `<bot schemaname="${xmlEscape(request.schemaName)}">`,
    // Reader-only access, Microsoft sign-in, and sign-in required: the same posture the workspace requests.
    '<accesscontrolpolicy>1</accesscontrolpolicy>',
    '<authenticationmode>2</authenticationmode>',
    '<authenticationtrigger>1</authenticationtrigger>',
    '<iscustomizable>1</iscustomizable>',
    `<language>${request.language}</language>`,
    `<name>${xmlEscape(request.displayName)}</name>`,
    '<runtimeprovider>0</runtimeprovider>',
    `<template>${MODERN_AGENT_TEMPLATE}</template>`,
    '</bot>',
  ].join('')
}

function botComponentXml(schemaName: string, componentType: number, name: string, botSchema: string): string {
  return [
    `<botcomponent schemaname="${xmlEscape(schemaName)}">`,
    `<componenttype>${componentType}</componenttype>`,
    '<iscustomizable>1</iscustomizable>',
    `<name>${xmlEscape(name)}</name>`,
    `<parentbotid><schemaname>${xmlEscape(botSchema)}</schemaname></parentbotid>`,
    '<statecode>0</statecode>',
    '<statuscode>1</statuscode>',
    '</botcomponent>',
  ].join('')
}

const SAFE_ENTRY = /^(?:\[Content_Types\]\.xml|solution\.xml|customizations\.xml|bots\/[A-Za-z][A-Za-z0-9_]{0,99}\/(?:bot\.xml|configuration\.json)|botcomponents\/[A-Za-z][A-Za-z0-9_]{0,99}\.(?:knowledge|skill)\.(?:source|procedure)\/(?:botcomponent\.xml|data))$/

export function buildModernAgentSolutionFiles(request: ModernAgentRequest, publisher: SolutionPublisher): Record<string, string> {
  assertPublisher(publisher, request)
  const schema = request.schemaName
  const components = buildModernAgentComponents(request)
  const files: Record<string, string> = {
    'solution.xml': solutionXml(request, publisher),
    'customizations.xml': CUSTOMIZATIONS_XML,
    [`bots/${schema}/bot.xml`]: botXml(request),
    [`bots/${schema}/configuration.json`]: JSON.stringify(buildModernAgentConfiguration(request), null, 2),
  }
  const dataParts: string[] = []
  for (const component of components) {
    files[`botcomponents/${component.schemaName}/botcomponent.xml`] =
      botComponentXml(component.schemaName, component.componentType, component.name, schema)
    files[`botcomponents/${component.schemaName}/data`] = component.data
    dataParts.push(`/botcomponents/${component.schemaName}/data`)
  }
  files['[Content_Types].xml'] =
    '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="xml" ContentType="application/octet-stream" /><Default Extension="json" ContentType="application/octet-stream" />' +
    dataParts.map(part => `<Override PartName="${part}" ContentType="application/octet-stream" />`).join('') +
    '</Types>'
  for (const [name, content] of Object.entries(files)) {
    if (!SAFE_ENTRY.test(name) || name.includes('..')) throw new SolutionPackageError('The package contains an unsafe file name.')
    if (Buffer.byteLength(content, 'utf8') > MAX_ENTRY_BYTES) throw new SolutionPackageError('The package contains a file that is too large.')
  }
  return files
}

export async function zipModernAgentSolution(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const name of Object.keys(files).sort()) zip.file(name, files[name]!, { date: ZIP_DATE, createFolders: false })
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  if (bytes.byteLength > MAX_SOLUTION_BYTES) throw new SolutionPackageError('The package is larger than the supported size.')
  return bytes
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, parseAttributeValue: false, processEntities: true })

function fail(): never {
  throw new SolutionPackageError('The generated package does not match the reviewed request. Nothing was sent.')
}

/**
 * Re-reads the finished zip and checks it against the reviewed request, the
 * same properties the downloadable preflight checks. Runs before anything is
 * uploaded, so a generator defect can never reach the environment.
 */
export async function verifyModernAgentSolution(bytes: Uint8Array, request: ModernAgentRequest, publisher: SolutionPublisher): Promise<void> {
  if (bytes.byteLength > MAX_SOLUTION_BYTES) fail()
  const zip = await JSZip.loadAsync(bytes)
  const names = Object.keys(zip.files).filter(name => !zip.files[name]!.dir)
  if (names.length > MAX_ENTRIES || names.some(name => !SAFE_ENTRY.test(name))) fail()
  const read = async (name: string): Promise<string> => {
    const entry = zip.file(name)
    if (!entry) return fail()
    const text = await entry.async('string')
    if (Buffer.byteLength(text, 'utf8') > MAX_ENTRY_BYTES) fail()
    return text
  }
  const schema = request.schemaName
  const components = buildModernAgentComponents(request)
  const expected = [
    '[Content_Types].xml', 'solution.xml', 'customizations.xml', `bots/${schema}/bot.xml`, `bots/${schema}/configuration.json`,
    ...components.flatMap(component => [`botcomponents/${component.schemaName}/botcomponent.xml`, `botcomponents/${component.schemaName}/data`]),
  ]
  if (names.length !== expected.length || expected.some(name => !names.includes(name))) fail()

  const solution = xml.parse(await read('solution.xml'))?.ImportExportXml?.SolutionManifest
  if (solution?.UniqueName !== schema || solution?.Managed !== '0' || solution?.Version !== SOLUTION_VERSION ||
      solution?.Publisher?.UniqueName !== publisher.uniqueName ||
      solution?.Publisher?.CustomizationPrefix !== publisher.customizationPrefix) fail()

  const bot = xml.parse(await read(`bots/${schema}/bot.xml`))?.bot
  if (bot?.['@_schemaname'] !== schema || bot?.name !== request.displayName || bot?.language !== request.language ||
      bot?.authenticationmode !== '2' || bot?.authenticationtrigger !== '1' || bot?.accesscontrolpolicy !== '1' ||
      bot?.template !== MODERN_AGENT_TEMPLATE) fail()

  let configuration: ReturnType<typeof buildModernAgentConfiguration>
  try {
    configuration = JSON.parse(await read(`bots/${schema}/configuration.json`))
  } catch {
    return fail()
  }
  const segments = configuration?.agentSettings?.instructions?.segments
  if (configuration?.authoringModel !== 'CliCopilot' || configuration?.recognizer?.$kind !== 'CLICopilotRecognizer' ||
      configuration?.agentSettings?.model?.series !== request.model ||
      !Array.isArray(segments) || segments.length !== 1 || segments[0]?.$kind !== 'StaticSegment' ||
      segments[0]?.value !== buildModernAgentInstructions(request)) fail()

  for (const component of components) {
    const part = xml.parse(await read(`botcomponents/${component.schemaName}/botcomponent.xml`))?.botcomponent
    if (part?.['@_schemaname'] !== component.schemaName || part?.parentbotid?.schemaname !== schema ||
        part?.componenttype !== String(component.componentType) || part?.name !== component.name) fail()
    if ((await read(`botcomponents/${component.schemaName}/data`)) !== component.data) fail()
  }
}

/** The request body `ImportSolutionAsync` takes. Overwrite and workflow activation are explicitly off. */
export function buildImportSolutionAsyncBody(zip: Uint8Array, importJobId: string) {
  return {
    OverwriteUnmanagedCustomizations: false,
    PublishWorkflows: false,
    CustomizationFile: Buffer.from(zip).toString('base64'),
    ImportJobId: importJobId,
  }
}
