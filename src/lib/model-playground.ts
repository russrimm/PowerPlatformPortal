/** Shared, browser-safe contracts for the page-only model playground. */
export const PLAYGROUND_LIMITS = {
  files: 3,
  fileBytes: 2 * 1024 * 1024,
  documentCharacters: 60_000,
  promptCharacters: 12_000,
  instructionCharacters: 12_000,
  maxOutputTokens: 8_192,
  requestBytes: 512 * 1024,
} as const

export interface PlaygroundDocument {
  name: string
  text: string
}

export interface PlaygroundDeployment {
  id: string
  name: string
  model: string
  format: string
  version: string | null
  state: string
  supported: boolean
  unsupportedReason?: string
  supportsTemperature: boolean
}

export interface PlaygroundDeploymentList {
  deployments: PlaygroundDeployment[]
  partial: boolean
}

export interface PlaygroundRequest {
  subscriptionId: string
  resourceId: string
  deploymentId: string
  instructions: string
  prompt: string
  documents: PlaygroundDocument[]
  maxOutputTokens: number
  temperature?: number
}

export interface PlaygroundResult {
  output: string
  model: string
  deploymentId: string
  finishReason: string
  status: 'completed' | 'incomplete' | 'blocked'
  usage: {
    inputTokens: number | null
    outputTokens: number | null
    totalTokens: number | null
  }
  durationMs: number
  auditWarning?: boolean
}
