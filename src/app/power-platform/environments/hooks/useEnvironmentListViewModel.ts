import { useMemo } from 'react'
import { PAGINATION_THRESHOLD, STORAGE_CHART_MAX_MULTIPLIER, STORAGE_CHART_ROUND_TO_MB } from '../constants'
import { ENV_TYPE_ORDER } from '../envStyles'
import { getEnvironmentType } from '../utils/environmentDashboard'

type EnvironmentRecord = {
  id?: string
  name?: string
  properties?: Record<string, any>
}

type EnvironmentsData = {
  value?: EnvironmentRecord[]
} | null | undefined

type UseEnvironmentListViewModelArgs = {
  environmentsData: EnvironmentsData
  envTransient: Record<string, any>
  sortBy: string
  expanded: Record<string, boolean>
  envSearch: string
  envTypeFilter: string
  currentPage: number
  itemsPerPage: number
}

/**
 * Centralized list-view model for environment details:
 * sorting, filtering, pagination, and page-local expanded-first ordering.
 */
export function useEnvironmentListViewModel({
  environmentsData,
  envTransient,
  sortBy,
  expanded,
  envSearch,
  envTypeFilter,
  currentPage,
  itemsPerPage,
}: UseEnvironmentListViewModelArgs) {
  const environmentsSorted = useMemo(() => {
    if (!environmentsData?.value) return null
    const withIdx = environmentsData.value.map((env, idx) => ({ env, idx }))

    withIdx.sort((a, b) => {
      const aKey = a.env.id || a.env.name || String(a.idx)
      const bKey = b.env.id || b.env.name || String(b.idx)
      const aProps = (envTransient[aKey]?.detail?.properties) || a.env.properties || {}
      const bProps = (envTransient[bKey]?.detail?.properties) || b.env.properties || {}

      if (sortBy === 'name') {
        const aName = (aProps.displayName || a.env.name || '').toLowerCase()
        const bName = (bProps.displayName || b.env.name || '').toLowerCase()
        return aName.localeCompare(bName)
      }

      if (sortBy === 'storage') {
        const getTotal = (props: Record<string, any>) => {
          if (!props.capacity || !Array.isArray(props.capacity)) return 0
          let database = 0
          let log = 0
          let file = 0
          props.capacity.forEach((cap: Record<string, any>) => {
            const type = String(cap.capacityType || '').toLowerCase()
            const actual = Number(cap.actualConsumption) || 0
            if (type.includes('database')) database = actual
            else if (type.includes('log')) log = actual
            else if (type.includes('file')) file = actual
          })
          return database + log + file
        }

        const aTotal = getTotal(aProps)
        const bTotal = getTotal(bProps)
        return bTotal - aTotal
      }

      if (sortBy === 'type') {
        const aType = getEnvironmentType({ properties: aProps })
        const bType = getEnvironmentType({ properties: bProps })
        const aOrder = aType in ENV_TYPE_ORDER ? ENV_TYPE_ORDER[aType as keyof typeof ENV_TYPE_ORDER] : 99
        const bOrder = bType in ENV_TYPE_ORDER ? ENV_TYPE_ORDER[bType as keyof typeof ENV_TYPE_ORDER] : 99
        if (aOrder !== bOrder) return aOrder - bOrder
        const aName = (aProps.displayName || a.env.name || '').toLowerCase()
        const bName = (bProps.displayName || b.env.name || '').toLowerCase()
        return aName.localeCompare(bName)
      }

      const aDef = getEnvironmentType({ properties: aProps }) === 'Default' ? 1 : 0
      const bDef = getEnvironmentType({ properties: bProps }) === 'Default' ? 1 : 0
      if (bDef !== aDef) return bDef - aDef
      return a.idx - b.idx
    })

    return withIdx.map((x) => x.env)
  }, [environmentsData, envTransient, sortBy])

  const { filteredEnvironments } = useMemo(() => {
    const base = environmentsSorted || []
    const q = envSearch.trim().toLowerCase()

    const filtered = base.filter((env) => {
      const key = env.id || env.name || ''
      const p = (envTransient[key]?.detail?.properties) || env.properties || {}
      const dn = (p.displayName || env.name || '').toLowerCase()

      const nameMatch = !q || dn.includes(q)
      const envType = getEnvironmentType({ properties: p })
      const typeMatch = envTypeFilter === 'all' || envType === envTypeFilter

      return nameMatch && typeMatch
    })

    const maxStorage = Math.max(
      ...base.map((env) => {
        const key = env.id || env.name || ''
        const props = (envTransient[key]?.detail?.properties) || env.properties || {}
        if (!props.capacity || props.capacity.length === 0) return 0

        let maxActual = 0
        props.capacity.forEach((cap: Record<string, any>) => {
          const type = String(cap.capacityType || '').toLowerCase()
          if (!type.includes('finops')) {
            const actual = Number(cap.actualConsumption) || 0
            maxActual = Math.max(maxActual, actual)
          }
        })
        return maxActual
      }),
      1
    )

    const globalMaxStorage =
      Math.ceil((maxStorage * STORAGE_CHART_MAX_MULTIPLIER) / STORAGE_CHART_ROUND_TO_MB) * STORAGE_CHART_ROUND_TO_MB

    return {
      filteredEnvironments: filtered,
      globalMaxStorage,
    }
  }, [environmentsSorted, envSearch, envTypeFilter, envTransient])

  const paginationData = useMemo(() => {
    const hasAnyExpanded = Object.values(expanded).some((val) => val === true)
    const shouldPaginate = filteredEnvironments.length >= PAGINATION_THRESHOLD
    const startIndex = shouldPaginate ? (currentPage - 1) * itemsPerPage : 0
    const endIndex = shouldPaginate ? startIndex + itemsPerPage : filteredEnvironments.length
    const paginatedEnvironments = filteredEnvironments.slice(startIndex, endIndex)
    // Choose the page first so expansion never moves its target off-page.
    const expandedIndex = paginatedEnvironments.findIndex(env => expanded[env.id || env.name || ''])
    if (expandedIndex > 0) {
      const [expandedEnvironment] = paginatedEnvironments.splice(expandedIndex, 1)
      paginatedEnvironments.unshift(expandedEnvironment)
    }
    const totalPages = shouldPaginate ? Math.ceil(filteredEnvironments.length / itemsPerPage) : 1
    const base = environmentsSorted || []

    return {
      hasAnyExpanded,
      shouldPaginate,
      startIndex,
      endIndex,
      paginatedEnvironments,
      totalPages,
      totalCount: base.length,
      filteredCount: filteredEnvironments.length,
    }
  }, [filteredEnvironments, currentPage, itemsPerPage, expanded, environmentsSorted])

  return {
    environmentsSorted,
    filteredEnvironments,
    paginationData,
  }
}
