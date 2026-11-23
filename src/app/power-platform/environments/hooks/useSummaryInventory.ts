import { useCallback, useEffect } from 'react'
import * as dataFetchers from '../services/dataFetchers'

type InventoryQueryResult<T> = {
  loading: boolean
  data: T[] | null
  error: string | null
}

type InventoryQueryResults = {
  environmentCount: InventoryQueryResult<any>
  ownerCount: InventoryQueryResult<any>
  recentResources: InventoryQueryResult<any>
}

type InventoryModalState = {
  data: any
  loading: boolean
}

type UseSummaryInventoryArgs = {
  activeTab: string
  setActiveTab: (tab: string) => void
  environmentsData: { value?: any[] } | null | undefined
  inventoryModal: InventoryModalState
  setInventoryModal: React.Dispatch<React.SetStateAction<any>>
  setInventoryMetrics: React.Dispatch<React.SetStateAction<any>>
  inventoryQueryResults: InventoryQueryResults
  setInventoryQueryResults: React.Dispatch<React.SetStateAction<InventoryQueryResults>>
}

/**
 * Handles summary-tab inventory bootstrap and inventory-query loading.
 */
export function useSummaryInventory({
  activeTab,
  setActiveTab,
  environmentsData,
  inventoryModal,
  setInventoryModal,
  setInventoryMetrics,
  inventoryQueryResults,
  setInventoryQueryResults,
}: UseSummaryInventoryArgs) {
  const loadAllInventoryQueries = useCallback(async () => {
    await dataFetchers.loadAllInventoryQueries(environmentsData, setInventoryQueryResults)
  }, [environmentsData, setInventoryQueryResults])

  // Ensure inventory query data loads for Summary tab on initial view.
  useEffect(() => {
    if (activeTab !== 'summary') return
    if (!environmentsData?.value || environmentsData.value.length === 0) return
    if (inventoryQueryResults?.environmentCount?.loading) return

    const hasAttempted =
      inventoryQueryResults?.environmentCount?.data ||
      inventoryQueryResults?.environmentCount?.error ||
      inventoryQueryResults?.ownerCount?.data ||
      inventoryQueryResults?.ownerCount?.error ||
      inventoryQueryResults?.recentResources?.data ||
      inventoryQueryResults?.recentResources?.error

    if (hasAttempted) return

    dataFetchers.loadAllInventoryQueries(environmentsData, setInventoryQueryResults)
  }, [
    activeTab,
    environmentsData,
    inventoryQueryResults?.environmentCount?.loading,
    inventoryQueryResults?.environmentCount?.data,
    inventoryQueryResults?.environmentCount?.error,
    inventoryQueryResults?.ownerCount?.data,
    inventoryQueryResults?.ownerCount?.error,
    inventoryQueryResults?.recentResources?.data,
    inventoryQueryResults?.recentResources?.error,
    setInventoryQueryResults,
  ])

  const handleSelectSummary = useCallback(async () => {
    setActiveTab('summary')

    if (!inventoryModal.data && !inventoryModal.loading) {
      setInventoryModal((prev: any) => ({ ...prev, loading: true, error: null }))
      try {
        const res = await fetch('/api/power-platform/inventory')
        if (!res.ok) {
          const errorText = await res.text()
          throw new Error(`HTTP ${res.status}: ${errorText}`)
        }

        const json = await res.json()
        const data = json.data || []
        const metrics = {
          canvasApps: data.find((d: any) => d.type === 'microsoft.powerapps/apps')?.resourceCount || 0,
          flows: data.find((d: any) => d.type === 'microsoft.flow/flows')?.resourceCount || 0,
          connectors: data.find((d: any) => d.type === 'microsoft.powerapps/connectors')?.resourceCount || 0,
          environments: data.find((d: any) => d.type === 'microsoft.powerapps/environments')?.resourceCount || 0,
        }

        setInventoryMetrics(metrics)
        setInventoryModal((prev: any) => ({ ...prev, data: json, loading: false, error: null }))
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        setInventoryModal((prev: any) => ({ ...prev, data: null, loading: false, error: message }))
      }
    }

    loadAllInventoryQueries()
  }, [
    inventoryModal.data,
    inventoryModal.loading,
    loadAllInventoryQueries,
    setActiveTab,
    setInventoryMetrics,
    setInventoryModal,
  ])

  return {
    handleSelectSummary,
    loadAllInventoryQueries,
  }
}
