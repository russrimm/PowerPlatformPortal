/**
 * Canonical types for Power Platform solution analysis.
 *
 * The same shapes are produced whether the solution ZIP came from a Dataverse
 * `ExportSolution` call or from a user upload, so both entry points share one
 * analyzer, one prompt brief, and one response contract.
 */

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low'

/** Where a solution ZIP came from. */
export type SolutionSource = 'dataverse-export' | 'dataverse-metadata' | 'upload'

/**
 * One file inside the solution archive.
 *
 * `container` is set when the file lives inside a nested archive (a Canvas App
 * `.msapp`), so a path can be traced back to the component that owns it.
 */
export interface SolutionFileEntry {
  /** Path within its own archive. */
  path: string
  /** Uncompressed size in bytes. */
  size: number
  /** Lowercase extension without the dot, or `unknown`. */
  extension: string
  /** Path of the enclosing `.msapp`, when this entry came from one. */
  container?: string
}

/** Text content read out of the archive, keyed by full path. */
export interface ExtractedText {
  /** Path → UTF-8 content. */
  contents: Record<string, string>
  /** Paths skipped because their content duplicated an earlier file. */
  duplicatePaths: string[]
}

/** Raw extraction result, before any interpretation. */
export interface SolutionExtraction {
  files: SolutionFileEntry[]
  directories: string[]
  /** Extension → file count. */
  filesByType: Record<string, number>
  totalFiles: number
  totalUncompressedBytes: number
  archiveBytes: number
  xml: ExtractedText
  json: ExtractedText
  text: ExtractedText
  /** Nested `.msapp` archives found in the solution, keyed by path. */
  canvasArchives: Record<string, Buffer>
  /** Non-fatal problems (unreadable entries, budget caps hit, zip-slip blocks). */
  warnings: string[]
  /** True when any entry was skipped because of a limit, so downstream statistics are partial. */
  partial: boolean
}

/** How sure the analyzer is about a finding. Heuristics are never labeled `high`. */
export type Confidence = 'high' | 'medium' | 'low'

export type FindingCategory =
  | 'formula'
  | 'delegation'
  | 'theme'
  | 'accessibility'
  | 'performance'
  | 'environment'
  | 'connections'
  | 'flows'
  | 'security'
  | 'alm'
  | 'publishing'
  | 'engine'

/** Where a finding was observed: app > screen > control > property, or a package file. */
export interface FindingLocation {
  component?: string
  app?: string
  screen?: string
  control?: string
  property?: string
  file?: string
}

/**
 * One rule-based finding. Every finding comes from a rule in the catalog
 * (`rules.ts`), so the ID, category, documentation link and wording are stable.
 */
export interface AnalysisFinding {
  ruleId: string
  category: FindingCategory
  severity: FindingSeverity
  confidence: Confidence
  title: string
  explanation: string
  recommendation: string
  /** Microsoft Learn page the rule is based on. */
  docUrl: string
  location: FindingLocation
  /** `app > screen > control > property`, built from `location`. */
  locationText: string
  /** Short, redacted evidence. Never a secret and never a literal URL or ID. */
  evidence?: string
  /** Identical findings at the same location collapse into one with a count. */
  occurrences: number
}

/** Per-formula statistics rolled up for an app or screen. */
export interface FormulaStats {
  formulaCount: number
  totalCharacters: number
  longest: { location: string; characters: number }[]
  mostComplex: { location: string; score: number; depth: number }[]
  maxNestingDepth: number
  /** Function name to number of calls across the scope. */
  functionUsage: Record<string, number>
}

export interface ScreenStats extends FormulaStats {
  screen: string
  controlCount: number
}

/** Values read from the canvas app package that describe the authoring engine. */
export interface CanvasEngineInfo {
  /** `Header.json` `DocVersion`: the document format version the app was last saved with. */
  docVersion?: string
  /** `Header.json` `MinVersionToLoad`: the oldest document version that can load the app. */
  minVersionToLoad?: string
  msappStructureVersion?: string
  /** `Properties.json` `OriginatingVersion`: the document version the app was created with. */
  originatingVersion?: string
  /** `Header.json` `LastSavedDateTimeUTC`. */
  lastSavedUtc?: string
  /** `canvasapp.createdbyclientversion` (Dataverse) or `<CreatedByClientVersion>` (package). */
  createdByClientVersion?: string
  /** `canvasapp.minclientversion` (Dataverse) or `<MinClientVersion>` (package). */
  minClientVersion?: string
  /** `canvasapp.appversion` (Dataverse). */
  appVersion?: string
  /** Where each value above was read from. */
  sources: string[]
}

export interface CanvasLayoutInfo {
  appType?: 'DesktopOrTablet' | 'Phone' | 'Web' | string
  width?: number
  height?: number
  orientation?: string
  scaleToFit?: boolean
  lockOrientation?: boolean
  maintainAspectRatio?: boolean
  /** `Properties.json` `DefaultConnectedDataSourceMaxGetRowsCount`: the "Data row limit" setting. */
  dataRowLimit?: number
}

export interface PaletteEntry {
  /** `#RRGGBB` for opaque colors, `#RRGGBBAA` otherwise. */
  hex: string
  count: number
  /** Properties the color was read from, for example `Fill`. */
  properties: string[]
}

export interface ContrastPair {
  location: string
  foreground: string
  background: string
  ratio: number
  minimum: number
  passes: boolean
}

export interface ThemeAnalysis {
  /** `Themes.json` `CurrentTheme`, when the package has one. */
  currentTheme?: string
  customThemeCount: number
  /** Controls using a classic template. */
  classicControls: number
  /** Controls using a PCF-based template (modern controls and code components). */
  pcfControls: number
  /** Color formulas that are literals (RGBA, ColorValue, Color.X, hex). */
  hardCodedColors: number
  /** Color formulas that reference something other than a literal (variables, named formulas, theme). */
  themedColors: number
  palette: PaletteEntry[]
  fontFamilies: Record<string, number>
  fontSizes: Record<string, number>
  contrast: ContrastPair[]
  /** Pairs that could not be computed, for example a transparent fill or an unknown color name. */
  contrastSkipped: number
}

export interface MediaAsset {
  path: string
  bytes: number
}

export interface CanvasControlStats {
  total: number
  perScreen: Record<string, number>
  templates: Record<string, number>
}

/** Publish and modify timestamps for one component, with their Dataverse sources. */
export interface PublishInfo {
  /** `canvasapp.lastpublishtime`, `appmodule.publishedon`, `bot.publishedon`. */
  lastPublished?: string
  /** `canvasapp.lastmodifiedtime`, `appmodule.modifiedon`, `bot.modifiedon`, ... */
  lastModified?: string
  /** True/false only when both timestamps were read. `undefined` means it cannot be determined. */
  modifiedAfterPublish?: boolean
  publishedSource?: string
  modifiedSource?: string
  note?: string
}

/** Everything learned about one Canvas App (`.msapp`). */
export interface CanvasAppSummary {
  /** `.msapp` path inside the solution. */
  path: string
  name: string
  /** Canvas App document/author version, when present. */
  version?: string
  screens: string[]
  dataSources: string[]
  connections: string[]
  formulasAnalyzed: number
  /** Positive signals such as `Concurrent()` usage. */
  goodPractices: string[]
  /** Set when the archive could not be read. */
  error?: string
  /** Dataverse logical name (`canvasapp.name`) or display name from the package metadata. */
  displayName?: string
  engine: CanvasEngineInfo
  /** Names from `Properties.json` `AppPreviewFlagsKey`. */
  previewFlags: string[]
  layout: CanvasLayoutInfo
  formulaStats: FormulaStats
  screenStats: ScreenStats[]
  controlStats: CanvasControlStats
  theme: ThemeAnalysis
  media: { count: number; totalBytes: number; largest: MediaAsset[] }
  packageBytes: number
  publish?: PublishInfo
  /** Set when parsing stopped early (size or count limits), so statistics are partial. */
  partial?: string
}

/** A security problem detected deterministically, without AI. */
export interface SecurityFinding {
  severity: FindingSeverity
  category:
    | 'exposed-secret'
    | 'hardcoded-credential'
    | 'weak-secret-storage'
    | 'connection-configuration'
    | 'insecure-endpoint'
  /** File the finding came from. */
  file: string
  /** Parameter, variable, or connection the finding is about. */
  subject: string
  detail: string
  /** Redacted evidence. Never the full secret. */
  preview?: string
}

export interface EnvironmentVariableSummary {
  schemaName: string
  displayName: string
  description: string
  isSecret: boolean
  isRequired: boolean
  hasDefaultValue: boolean
  /** Option label of `environmentvariabledefinition.type`. */
  type?: string
  typeCode?: number
  /** Never set for secret variables. Secret-like text is replaced with a marker. */
  defaultValue?: string
  /** Never set for secret variables. Only read from Dataverse, never from the package. */
  currentValue?: string
  /** Whether a current value exists in THIS environment. Unknown without a Dataverse read. */
  hasCurrentValue?: boolean
  /** True/false only when both values were read and are not secret. */
  currentDiffersFromDefault?: boolean
  /** Apps and flows in the package whose text mentions this variable. */
  referencedBy?: string[]
  modifiedOn?: string
  /** Where each fact came from. */
  sources?: ('package' | 'dataverse')[]
}

/** A connection reference with the connector it targets and where it is used. */
export interface ConnectionReferenceSummary {
  logicalName: string
  displayName?: string
  connector?: string
  connectorKind: 'standard' | 'custom' | 'http' | 'unknown'
  /** Dataverse only: whether a connection is bound in this environment. */
  hasConnection?: boolean
  active?: boolean
  managed?: boolean
  usedBy: string[]
  sources: ('package' | 'dataverse')[]
}

/** One cloud flow, summarized from its definition and (when read) its Dataverse row. */
export interface FlowSummary {
  name: string
  fileName?: string
  /** `workflow.statecode` label, when read from Dataverse. */
  state?: string
  triggerTypes: string[]
  connectors: string[]
  actionCount: number
  hasHttpAction: boolean
  loopCount: number
  maxLoopDepth: number
  failureHandlers: number
  findingCount: number
  publish?: PublishInfo
}

export interface CoverageEntry {
  area: string
  status: 'analyzed' | 'partial' | 'unavailable' | 'skipped'
  /** Why, in plain language. Never an upstream message. */
  detail: string
}

export interface Recommendation {
  id: string
  title: string
  impact: 'high' | 'medium' | 'low'
  effort: 'high' | 'medium' | 'low'
  confidence: Confidence
  rationale: string
  docUrl: string
  ruleIds: string[]
  /** Findings (including collapsed occurrences) behind this recommendation. */
  affected: number
  priority: number
}

export interface HealthCategoryScore {
  category: FindingCategory
  counts: Record<FindingSeverity, number>
  /** 0-100, or `null` when the area was not analyzed so no score is claimed. */
  score: number | null
}

/** Transparent scoring: score = 100 minus the sum of severity weight x confidence factor. */
export interface HealthSummary {
  counts: Record<FindingSeverity, number>
  categories: HealthCategoryScore[]
  scoring: {
    severityWeights: Record<FindingSeverity, number>
    confidenceFactors: Record<Confidence, number>
    formula: string
  }
}

export interface DependencyEntry {
  requiredComponent: string
  requiredType?: string
  dependentComponent?: string
  dependentType?: string
}

/** A component with its timestamps, for the publish table. */
export interface ComponentTimestamp {
  kind: 'canvas-app' | 'model-driven-app' | 'cloud-flow' | 'agent' | 'web-resource'
  id: string
  name: string
  state?: string
  managed?: boolean
  publish: PublishInfo
}

/** Outcome of one Dataverse read. A failed read never looks like an empty result. */
export interface LiveSectionStatus {
  name: string
  status: 'ok' | 'failed' | 'skipped'
  /** Static, safe description. Never an upstream message. */
  detail?: string
  truncated?: boolean
}

/** Metadata read live from Dataverse for the selected solution (read-only GETs). */
export interface LiveMetadata {
  readAt: string
  solution: {
    solutionId: string
    uniqueName?: string
    displayName?: string
    description?: string
    version?: string
    isManaged?: boolean
    publisher?: string
    publisherPrefix?: string
    createdOn?: string
    modifiedOn?: string
    installedOn?: string
    isPatch: boolean
    parentSolution?: string
    hasStagedUpgrade?: boolean
    patchCount?: number
  }
  componentCounts: { label: string; count: number }[]
  totalComponents: number
  dependencies: DependencyEntry[]
  timestamps: ComponentTimestamp[]
  canvasApps: {
    id: string
    name: string
    displayName?: string
    status?: string
    engine: CanvasEngineInfo
    publish: PublishInfo
  }[]
  sections: LiveSectionStatus[]
}

/** Deterministic lint findings for one cloud flow. */
export interface FlowLintEntry {
  fileName: string
  flowName: string
  summary: {
    total: number
    critical: number
    high: number
    medium: number
    low: number
  }
  findings: {
    severity: FindingSeverity
    rule: string
    message: string
    path?: string
  }[]
}

/** Component census of the solution. */
export interface ComponentInventory {
  entities: string[]
  forms: number
  views: number
  flows: string[]
  classicWorkflows: string[]
  canvasApps: string[]
  modelDrivenApps: string[]
  connectionReferences: string[]
  customConnectors: string[]
  webResources: string[]
  pluginAssemblies: string[]
  securityRoles: string[]
  environmentVariables: EnvironmentVariableSummary[]
}

/** High-level solution identity, read from `solution.xml`. */
export interface SolutionManifest {
  uniqueName?: string
  displayName?: string
  version?: string
  publisher?: string
  publisherPrefix?: string
  managed?: boolean
}

/** Aggregate counts used for the report header and the AI brief. */
export interface AnalysisStatistics {
  archiveBytes: number
  totalFiles: number
  totalDirectories: number
  filesByType: Record<string, number>
  duplicateFilesSkipped: number
  canvasAppsAnalyzed: number
  formulasAnalyzed: number
  flowsLinted: number
  flowFindings: number
  securityFindings: number
  criticalFindings: number
  highFindings: number
  /** Unified findings kept in the report, after de-duplication and the output cap. */
  totalFindings: number
  /** Findings dropped because the output cap was reached. Zero means nothing was dropped. */
  findingsOmitted: number
}

/**
 * Complete deterministic analysis. Produced with no AI involvement, so it is
 * reproducible and safe to render even when the AI call fails.
 */
export interface SolutionAnalysis {
  source: SolutionSource
  /** File name of the analyzed archive. */
  fileName: string
  manifest: SolutionManifest
  inventory: ComponentInventory
  flowLint: FlowLintEntry[]
  canvasApps: CanvasAppSummary[]
  security: SecurityFinding[]
  statistics: AnalysisStatistics
  warnings: string[]
  analyzer: { version: string; ruleSetVersion: string; generatedAt: string }
  /** Every rule-based finding across apps, flows, environment variables and the solution. */
  findings: AnalysisFinding[]
  flows: FlowSummary[]
  connectionReferences: ConnectionReferenceSummary[]
  /** Present when the analysis read Dataverse metadata (not for an uploaded ZIP). */
  live?: LiveMetadata
  coverage: CoverageEntry[]
  recommendations: Recommendation[]
  health: HealthSummary
}

/** Response envelope shared by both analyze routes. */
export interface SolutionAnalysisResponse {
  success: true
  /** Markdown report from the model. Null when AI was skipped or failed. */
  analysis: string | null
  /** Present when the deterministic analysis succeeded but AI did not. */
  analysisError?: string
  metadata: SolutionAnalysis & {
    tokensUsed: number
    /** Approximate token size of the brief sent to the model. */
    briefTokens: number
    model?: string
    /**
     * Flattened fields kept for the existing environments AnalysisModal, which
     * reads them off the metadata root.
     */
    solutionName?: string
    solutionDisplayName?: string
    version?: string
    publisher?: string
    managed?: boolean
    filename?: string
    size?: number
  }
}
