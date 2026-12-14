import AdmZip from 'adm-zip'

/**
 * Synthetic solution and canvas app packages, generated in memory for tests.
 *
 * Everything here is fictional (Fabrikam, 00000000-style IDs). The package
 * layouts follow the public structure of Power Apps `.msapp` files and
 * Dataverse solution exports, but contain no real customer content.
 */

export interface FixtureControl {
  name: string
  template?: string
  templateId?: string
  rules?: Record<string, string>
  children?: FixtureControl[]
}

function control(node: FixtureControl, depth = 0): Record<string, unknown> {
  return {
    Name: node.name,
    Template: {
      Id: node.templateId ?? (depth === 0 ? 'http://microsoft.com/appmagic/screen' : `http://microsoft.com/appmagic/${node.template ?? 'label'}`),
      Name: node.template ?? (depth === 0 ? 'screen' : 'label'),
    },
    Rules: Object.entries(node.rules ?? {}).map(([Property, InvariantScript]) => ({ Property, InvariantScript, Category: 'Behavior' })),
    Children: (node.children ?? []).map((child) => control(child, depth + 1)),
  }
}

export interface FixtureApp {
  name?: string
  header?: Record<string, unknown> | null
  properties?: Record<string, unknown> | null
  themes?: Record<string, unknown> | null
  dataSources?: string[]
  onStart?: string
  startScreen?: string
  screens?: FixtureControl[]
  media?: { name: string; bytes: number }[]
  /** Extra raw files, keyed by path inside the msapp. */
  extra?: Record<string, string | Buffer>
}

/** Builds a packed `.msapp` (Controls/*.json, Header.json, Properties.json, ...). */
export function buildMsapp(app: FixtureApp = {}): Buffer {
  const zip = new AdmZip()
  const put = (path: string, value: unknown) =>
    zip.addFile(path, Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8'))

  if (app.header !== null) {
    put('Header.json', app.header ?? {
      DocVersion: '1.338', MinVersionToLoad: '1.331', MSAppStructureVersion: '2.4', LastSavedDateTimeUTC: '2026-01-15T10:00:00Z',
    })
  }
  if (app.properties !== null) {
    put('Properties.json', app.properties ?? {
      Name: app.name ?? 'Fabrikam Inspections', OriginatingVersion: '1.300', DocumentAppType: 0,
      DocumentLayoutWidth: 1366, DocumentLayoutHeight: 768, DocumentLayoutScaleToFit: false,
      DocumentLayoutLockOrientation: false, DefaultConnectedDataSourceMaxGetRowsCount: 500, AppPreviewFlagsKey: [],
    })
  }
  if (app.themes) put('Themes.json', app.themes)
  put('References/DataSources.json', { DataSources: (app.dataSources ?? []).map((name) => ({ Name: name, Type: 'NativeCDSDataSourceInfo' })) })

  const appRules: Record<string, string> = {}
  if (app.onStart !== undefined) appRules.OnStart = app.onStart
  if (app.startScreen !== undefined) appRules.StartScreen = app.startScreen
  put('Controls/1.json', {
    TopParent: {
      Name: 'App',
      Template: { Id: 'http://microsoft.com/appmagic/appinfo', Name: 'appinfo' },
      Rules: Object.entries(appRules).map(([Property, InvariantScript]) => ({ Property, InvariantScript })),
      Children: [],
    },
  })
  ;(app.screens ?? []).forEach((screen, index) => put(`Controls/${index + 2}.json`, { TopParent: control(screen) }))

  for (const asset of app.media ?? []) {
    // Pseudo-random bytes so the entry stays large after compression.
    const data = Buffer.alloc(asset.bytes)
    let seed = 12345
    for (let i = 0; i < data.length; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      data[i] = seed & 0xff
    }
    zip.addFile(`Assets/Images/${asset.name}`, data)
  }
  for (const [path, value] of Object.entries(app.extra ?? {})) {
    zip.addFile(path, Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'))
  }
  return zip.toBuffer()
}

export interface FixtureSolution {
  uniqueName?: string
  displayName?: string
  version?: string
  managed?: boolean
  publisher?: string
  prefix?: string
  /** Canvas apps keyed by logical name. */
  apps?: Record<string, Buffer | { msapp: Buffer; meta?: { createdByClientVersion?: string; minClientVersion?: string; appVersion?: string; displayName?: string } }>
  flows?: Record<string, unknown>
  workflows?: { name: string; jsonFileName: string; stateCode?: string }[]
  environmentVariables?: { schemaName: string; displayName?: string; type?: string; defaultValue?: string; description?: string; extraFiles?: Record<string, string> }[]
  connectionReferences?: { logicalName: string; displayName?: string; connectorId?: string }[]
  missingDependencies?: { requiredName: string; requiredSolution?: string; dependent?: string }[]
  webResources?: Record<string, string>
  extra?: Record<string, string | Buffer>
}

/** Builds a solution export with the same folder layout as a Dataverse export. */
export function buildSolution(solution: FixtureSolution = {}): Buffer {
  const zip = new AdmZip()
  const text = (path: string, value: string) => zip.addFile(path, Buffer.from(value, 'utf8'))

  const missing = (solution.missingDependencies ?? []).map((item) =>
    `<MissingDependency><Required key="k1" type="1" displayName="${item.requiredName}" solution="${item.requiredSolution ?? ''}" /><Dependent key="k2" type="29" displayName="${item.dependent ?? 'A flow'}" /></MissingDependency>`).join('')
  text('solution.xml', `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml><SolutionManifest>
<UniqueName>${solution.uniqueName ?? 'FabrikamInspections'}</UniqueName>
<LocalizedNames><LocalizedName description="${solution.displayName ?? 'Fabrikam Inspections'}" languagecode="1033" /></LocalizedNames>
<Version>${solution.version ?? '1.0.0.0'}</Version>
<Managed>${solution.managed ? '1' : '0'}</Managed>
<Publisher><UniqueName>fabrikam</UniqueName><LocalizedNames><LocalizedName description="${solution.publisher ?? 'Fabrikam Labs'}" languagecode="1033" /></LocalizedNames><CustomizationPrefix>${solution.prefix ?? 'fab'}</CustomizationPrefix></Publisher>
<RootComponents />
<MissingDependencies>${missing}</MissingDependencies>
</SolutionManifest></ImportExportXml>`)

  const workflowXml = (solution.workflows ?? []).map((workflow) =>
    `<Workflow WorkflowId="{00000000-0000-0000-0000-000000000001}" Name="${workflow.name}"><JsonFileName>${workflow.jsonFileName}</JsonFileName><Category>5</Category><StateCode>${workflow.stateCode ?? '1'}</StateCode></Workflow>`).join('')
  const referencesXml = (solution.connectionReferences ?? []).map((reference) =>
    `<connectionreference connectionreferencelogicalname="${reference.logicalName}"><connectionreferencedisplayname>${reference.displayName ?? reference.logicalName}</connectionreferencedisplayname><connectorid>${reference.connectorId ?? '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps'}</connectorid><statecode>0</statecode></connectionreference>`).join('')
  text('customizations.xml', `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml><Entities /><Workflows>${workflowXml}</Workflows><connectionreferences>${referencesXml}</connectionreferences></ImportExportXml>`)

  for (const variable of solution.environmentVariables ?? []) {
    text(`environmentvariabledefinitions/${variable.schemaName}/environmentvariabledefinition.xml`, `<?xml version="1.0" encoding="utf-8"?>
<environmentvariabledefinition schemaname="${variable.schemaName}">
${variable.defaultValue !== undefined ? `<defaultvalue>${variable.defaultValue}</defaultvalue>` : ''}
<description default="${variable.description ?? ''}" />
<displayname default="${variable.displayName ?? variable.schemaName}"><label description="${variable.displayName ?? variable.schemaName}" languagecode="1033" /></displayname>
<isrequired>0</isrequired>
<secretstore>0</secretstore>
<type>${variable.type ?? '100000000'}</type>
</environmentvariabledefinition>`)
    for (const [path, content] of Object.entries(variable.extraFiles ?? {})) text(`environmentvariabledefinitions/${variable.schemaName}/${path}`, content)
  }

  for (const [name, value] of Object.entries(solution.apps ?? {})) {
    const entry = Buffer.isBuffer(value) ? { msapp: value, meta: undefined } : value
    zip.addFile(`CanvasApps/${name}_DocumentUri.msapp`, entry.msapp)
    if (entry.meta) {
      text(`CanvasApps/${name}.meta.xml`, `<CanvasApp><Name>${name}</Name><DisplayName>${entry.meta.displayName ?? name}</DisplayName><AppVersion>${entry.meta.appVersion ?? '2026-01-15T10:00:00Z'}</AppVersion><CreatedByClientVersion>${entry.meta.createdByClientVersion ?? ''}</CreatedByClientVersion><MinClientVersion>${entry.meta.minClientVersion ?? ''}</MinClientVersion><Status>Ready</Status></CanvasApp>`)
    }
  }

  for (const [name, definition] of Object.entries(solution.flows ?? {})) {
    text(`Workflows/${name}-00000000-0000-0000-0000-000000000001.json`, JSON.stringify(definition))
  }
  for (const [path, content] of Object.entries(solution.webResources ?? {})) text(`WebResources/${path}`, content)
  for (const [path, value] of Object.entries(solution.extra ?? {})) zip.addFile(path, Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'))
  return zip.toBuffer()
}

/** A flow definition shaped like a Power Automate export. */
export function flowDefinition(input: {
  displayName: string
  triggers?: Record<string, unknown>
  actions?: Record<string, unknown>
  connectionReferences?: Record<string, unknown>
  parameters?: Record<string, unknown>
}): Record<string, unknown> {
  return {
    properties: {
      displayName: input.displayName,
      connectionReferences: input.connectionReferences ?? {},
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        parameters: input.parameters ?? {},
        triggers: input.triggers ?? { manual: { type: 'Request', kind: 'Button', inputs: { schema: {} } } },
        actions: input.actions ?? {},
      },
    },
  }
}
