/**
 * Canonical types for Power Platform solution analysis.
 *
 * The same shapes are produced whether the solution ZIP came from a Dataverse
 * `ExportSolution` call or from a user upload, so both entry points share one
 * analyzer, one prompt brief, and one response contract.
 */

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low'

/** Where a solution ZIP came from. */
export type SolutionSource = 'dataverse-export' | 'upload'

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
}

/** A risky or noteworthy Power Fx formula found in a Canvas App. */
export interface CanvasFormulaFinding {
  /** e.g. `Screen1.Button1.OnSelect`. */
  context: string
  severity: FindingSeverity
  message: string
  /** Truncated formula text, for evidence. */
  sample?: string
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
  findings: CanvasFormulaFinding[]
  /** Positive signals such as `Concurrent()` usage. */
  goodPractices: string[]
  /** Set when the archive could not be read. */
  error?: string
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
