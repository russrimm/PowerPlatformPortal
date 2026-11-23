export interface EnvironmentOption {
  id: string
  label: string
}

/** Last known protection state for one environment, from the bulk status read. */
export type ThreatDetectionStatus =
  | { state: 'known'; enabled: boolean; appId: string; endpoint: string; failClose: boolean }
  | { state: 'error'; message: string }

export interface BulkResult {
  environmentId: string
  status: 'success' | 'error'
  settings?: {
    enabled: boolean
    appId: string
    endpoint: string
    failClose: boolean
  }
  error?: string
  upstreamStatus?: number
}
