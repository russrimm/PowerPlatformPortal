import { useMemo } from 'react'

interface Capacity {
  capacityType?: string
  actualConsumption?: number | string
}

interface EnvProperties {
  displayName?: string
  environmentSku?: string
  capacity?: Capacity[]
}

interface Environment {
  id?: string
  name?: string
  properties?: EnvProperties
}

interface TransientDetail {
  detail?: { properties?: EnvProperties }
}

interface EnvTypeCounts {
  Production: number
  Sandbox: number
  Developer: number
  Teams: number
  Trial: number
}

interface EnvBreakdownItem {
  name: string
  db: number
  log: number
  file: number
}

interface EnvironmentSummaryResult {
  totalDatabase: number
  totalLog: number
  totalFile: number
  envBreakdown: EnvBreakdownItem[]
  envTypeCounts: EnvTypeCounts
  totalCount: number
}

export function useEnvironmentSummary(
  environmentsValue: Environment[] | null | undefined,
  envTransient: Record<string, TransientDetail>,
  isDevelopment: boolean
): EnvironmentSummaryResult {
  return useMemo(() => {
    if (!environmentsValue) {
      return {
        totalDatabase: 0,
        totalLog: 0,
        totalFile: 0,
        envBreakdown: [],
        envTypeCounts: { Production: 0, Sandbox: 0, Developer: 0, Teams: 0, Trial: 0 },
        totalCount: 0,
      }
    }

    let totalDatabase = 0
    let totalLog = 0
    let totalFile = 0
    const envBreakdown: EnvBreakdownItem[] = []
    const envTypeCounts: EnvTypeCounts = { Production: 0, Sandbox: 0, Developer: 0, Teams: 0, Trial: 0 }

    environmentsValue.forEach((env) => {
      const envKey = env.id || env.name || ''
      const props: EnvProperties = envTransient[envKey]?.detail?.properties ?? env.properties ?? {}

      const envSku = props.environmentSku as keyof EnvTypeCounts | undefined
      if (envSku && Object.prototype.hasOwnProperty.call(envTypeCounts, envSku)) {
        envTypeCounts[envSku]++
      }

      if (Array.isArray(props.capacity)) {
        let envDb = 0
        let envLog = 0
        let envFile = 0

        props.capacity.forEach((cap) => {
          const type = String(cap.capacityType || '').toLowerCase()
          const actual = Number(cap.actualConsumption) || 0
          if (type.includes('database')) {
            totalDatabase += actual
            envDb += actual
          } else if (type.includes('log')) {
            totalLog += actual
            envLog += actual
          } else if (type.includes('file')) {
            totalFile += actual
            envFile += actual
          }
        })

        if ((envDb > 1000 || envLog > 1000 || envFile > 1000) && isDevelopment) {
          envBreakdown.push({ name: props.displayName || env.name || '', db: envDb, log: envLog, file: envFile })
        }
      }
    })

    return {
      totalDatabase,
      totalLog,
      totalFile,
      envBreakdown,
      envTypeCounts,
      totalCount: environmentsValue.length - 1, // Exclude Default
    }
  }, [environmentsValue, envTransient, isDevelopment])
}
