import { ENV_STYLES, ENV_TYPE_ORDER } from '../envStyles'
import type { EnvironmentRecord } from '../types'

export function getEnvironmentType(environment: { properties: { isDefault?: boolean; environmentSku?: string } }): string {
  return environment.properties.isDefault ? 'Default' : environment.properties.environmentSku || 'Unknown'
}

export function getEnvironmentAccent(type: string): string {
  return ENV_STYLES[type]?.bgColor ?? 'var(--portal-chart-axis)'
}

export function getEnvironmentStorageMB(environment: EnvironmentRecord): number | null {
  const capacity = environment.properties.capacity
  if (!Array.isArray(capacity)) return null

  const storage = capacity.filter(({ capacityType }) => {
    const type = String(capacityType).toLowerCase()
    return !type.includes('finops') && ['database', 'log', 'file'].some(part => type.includes(part))
  })
  if (storage.length === 0 || storage.some(({ actualConsumption }) =>
    typeof actualConsumption !== 'number' || !Number.isFinite(actualConsumption) || actualConsumption < 0
  )) return null

  // The environment capacity contract and the shared formatter use MB.
  return storage.reduce((total, item) => total + item.actualConsumption, 0)
}

export function getEnvironmentDashboard(environments: EnvironmentRecord[]) {
  const counts = new Map<string, number>()
  let totalStorageMB = 0
  let storageReportingCount = 0
  let maxStorageMB = 1

  for (const environment of environments) {
    const type = getEnvironmentType(environment)
    counts.set(type, (counts.get(type) ?? 0) + 1)
    const storage = getEnvironmentStorageMB(environment)
    if (storage !== null) {
      totalStorageMB += storage
      storageReportingCount++
      maxStorageMB = Math.max(maxStorageMB, storage)
    }
  }

  let cursor = 0
  const mix = [...counts].sort(([a], [b]) =>
    (ENV_TYPE_ORDER[a] ?? 99) - (ENV_TYPE_ORDER[b] ?? 99) || a.localeCompare(b)
  ).map(([type, count]) => {
    const percentage = count / environments.length * 100
    const color = getEnvironmentAccent(type)
    const segment = `${color} ${cursor}% ${cursor + percentage}%`
    cursor += percentage
    return { type, count, percentage, color, segment }
  })

  return {
    totalCount: environments.length,
    productionCount: counts.get('Production') ?? 0,
    sandboxCount: counts.get('Sandbox') ?? 0,
    totalStorageMB,
    storageReportingCount,
    maxStorageMB,
    mix,
    gradient: mix.length ? mix.map(item => item.segment).join(', ') : 'var(--portal-standard-border) 0% 100%',
  }
}
