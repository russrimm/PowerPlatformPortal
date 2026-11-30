import { useCallback } from 'react'
import { classifyAuthFailure, describeFailureMessage, recoverPortalSession } from '@/lib/clientAuthRecovery'

type ModalSetter<T> = React.Dispatch<React.SetStateAction<T>>

type EnvironmentVariablesModalState = {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  instanceUrl: string | null
}

type TableDataModalState = {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  columns: string[]
  instanceUrl: string | null
  logicalName: string | null
  entitySetName: string | null
  displayName: string | null
}

type UseDataverseModalActionsArgs = {
  fetchWithRefresh: (url: string, retryCount?: number) => Promise<Response>
  setEnvironmentVariablesModal: ModalSetter<EnvironmentVariablesModalState>
  setTableDataModal: ModalSetter<TableDataModalState>
  toDataverseApiUrl: (instanceUrl: string) => string
  fetchJson: (url: string) => Promise<any>
}

/**
 * Encapsulates Dataverse-related modal data loaders used by the environments page.
 */
export function useDataverseModalActions({
  fetchWithRefresh,
  setEnvironmentVariablesModal,
  setTableDataModal,
  toDataverseApiUrl,
  fetchJson,
}: UseDataverseModalActionsArgs) {
  const fetchEnvironmentVariables = useCallback(async (instanceUrl: string) => {
    setEnvironmentVariablesModal({
      open: true,
      items: [],
      title: 'Environment Variables',
      loading: true,
      error: null,
      instanceUrl,
    })

    try {
      const response = await fetchWithRefresh(
        `/api/power-platform/environment-variables?instanceUrl=${encodeURIComponent(instanceUrl)}`
      )
      const json = await response.json()

      if (!response.ok) {
        if (classifyAuthFailure(response.status, json, 'environment variables')?.kind === 'session') {
          recoverPortalSession()
          return
        }
        setEnvironmentVariablesModal({
          open: true,
          items: [],
          title: 'Environment Variables',
          loading: false,
          error: describeFailureMessage(response.status, json, 'environment variables'),
          instanceUrl,
        })
        return
      }

      const items = Array.isArray(json?.value) ? json.value : []
      setEnvironmentVariablesModal({
        open: true,
        items,
        title: `Environment Variables (${items.length})`,
        loading: false,
        error: null,
        instanceUrl,
      })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setEnvironmentVariablesModal({
        open: true,
        items: [],
        title: 'Environment Variables',
        loading: false,
        error: message,
        instanceUrl,
      })
    }
  }, [fetchWithRefresh, setEnvironmentVariablesModal])

  const fetchConnectionReferences = useCallback(async (instanceUrl: string | null) => {
    if (!instanceUrl) return

    const logicalName = 'connectionreference'
    const displayName = 'Connection References'
    const apiUrl = toDataverseApiUrl(instanceUrl)

    setTableDataModal({
      open: true,
      items: [],
      title: `${displayName} Data`,
      loading: true,
      error: null,
      columns: [],
      instanceUrl,
      logicalName,
      entitySetName: null,
      displayName,
    })

    try {
      let entitySet = 'connectionreferences'
      try {
        const metadataParams = new URLSearchParams({
          instanceUrl: apiUrl,
          entitySet: 'EntityDefinitions',
          '$filter': `LogicalName eq '${logicalName}'`,
          '$select': 'LogicalName,EntitySetName',
        })
        const metadataJson = await fetchJson(`/api/power-platform/dataverse/query?${metadataParams.toString()}`)
        if (metadataJson?.value?.[0]?.EntitySetName) {
          entitySet = metadataJson.value[0].EntitySetName
        }
      } catch (metaError) {
        console.warn('Connection references metadata lookup failed, using default entity set.', metaError)
      }

      const columnOrder = [
        'connectionreferencelogicalname',
        'createdon',
        'connectorid',
        'description',
        'connectionid',
        'solutionid',
        'modifiedon',
        'ismanaged',
        'connectionreferenceid',
        'connectionreferencedisplayname',
        'iscustomizable',
      ]

      const selectFields = [
        'connectionreferencelogicalname',
        'createdon',
        'connectorid',
        'description',
        'connectionid',
        'solutionid',
        'modifiedon',
        'ismanaged',
        'connectionreferenceid',
        'connectionreferencedisplayname',
        'iscustomizable',
      ]

      const params = new URLSearchParams({
        instanceUrl: apiUrl,
        entitySet,
        '$select': selectFields.join(','),
        '$orderby': 'modifiedon desc',
        '$top': '100',
      })

      let json: any
      let items: any[] = []
      try {
        json = await fetchJson(`/api/power-platform/dataverse/query?${params.toString()}`)
        items = Array.isArray(json?.value) ? json.value : []
      } catch {
        const fallbackParams = new URLSearchParams({
          instanceUrl: apiUrl,
          entitySet,
          '$select': selectFields
            .filter((field) => field !== 'connectionid' && field !== 'solutionid')
            .join(','),
          '$orderby': 'modifiedon desc',
          '$top': '100',
        })
        json = await fetchJson(`/api/power-platform/dataverse/query?${fallbackParams.toString()}`)
        items = Array.isArray(json?.value) ? json.value : []
      }

      const mappedItems = items.map((item) => ({
        connectionreferencelogicalname: item.connectionreferencelogicalname ?? null,
        createdon: item.createdon ?? null,
        connectorid: item.connectorid ?? null,
        description: item.description ?? null,
        connectionid: item.connectionid ?? null,
        solutionid: item.solutionid ?? null,
        modifiedon: item.modifiedon ?? null,
        ismanaged: item.ismanaged ?? null,
        connectionreferenceid: item.connectionreferenceid ?? null,
        connectionreferencedisplayname: item.connectionreferencedisplayname ?? null,
        iscustomizable: item.iscustomizable ?? null,
      }))

      setTableDataModal({
        open: true,
        items: mappedItems,
        title: `${displayName} Data (${mappedItems.length} records)`,
        loading: false,
        error: null,
        columns: columnOrder,
        instanceUrl,
        logicalName,
        entitySetName: entitySet,
        displayName,
      })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setTableDataModal({
        open: true,
        items: [],
        title: `${displayName} Data`,
        loading: false,
        error: message,
        columns: [],
        instanceUrl,
        logicalName,
        entitySetName: null,
        displayName,
      })
    }
  }, [fetchJson, setTableDataModal, toDataverseApiUrl])

  return {
    fetchEnvironmentVariables,
    fetchConnectionReferences,
  }
}
