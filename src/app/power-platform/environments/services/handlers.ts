/**
 * Environment operation handlers
 * Large handler functions extracted from the main page component
 */
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import { showResultDialog } from '@/app/components/Toast'
import type { AnalysisModalState } from '../hooks/useModalStates'
import type { ConfirmFn } from '@/components/ui/use-confirm'

// Export solution with polling and download
type SourceAppAction = 'keep' | 'quarantine' | 'delete'

interface SourceApp {
  appId: string
  canvasAppId: string
  displayName?: string
}

function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null
  for (const name of getCsrfCookieCandidates()) {
    const cookie = document.cookie.split('; ').find(entry => entry.startsWith(`${name}=`))
    if (!cookie) continue
    const value = decodeURIComponent(cookie.split('=')[1] ?? '')
    const token = value.split('|')[0] || null
    if (token) return token
  }
  return null
}

async function fetchSolutionSourceApps(instanceUrl: string, solutionId?: string): Promise<SourceApp[]> {
  if (!solutionId) return []

  const params = new URLSearchParams({ instanceUrl, solutionId })
  const res = await fetch(`/api/power-platform/dataverse/solutions/source-apps?${params.toString()}`)
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(data?.error || `Failed to find source apps (${res.status})`)
  }
  return Array.isArray(data?.apps) ? data.apps : []
}

async function applySourceAppAction(
  action: SourceAppAction,
  instanceUrl: string,
  environmentId: string | undefined,
  solution: { solutionid?: string; solutionidunique?: string; uniquename: string; friendlyname?: string },
): Promise<string | null> {
  if (action === 'keep') return null
  if (!environmentId) {
    throw new Error('Source environment ID is required to update source apps')
  }

  const apps = await fetchSolutionSourceApps(instanceUrl, solution.solutionid || solution.solutionidunique)
  if (apps.length === 0) {
    return `No source canvas apps were found in "${solution.friendlyname || solution.uniquename}".`
  }

  for (const app of apps) {
    const endpoint = action === 'quarantine'
      ? '/api/power-platform/apps/quarantine'
      : '/api/power-platform/dataverse/canvasapps/delete'
    const body = action === 'quarantine'
      ? { appName: app.appId, environmentId, block: true }
      : { instanceUrl, appId: app.canvasAppId, appName: app.displayName || app.appId }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const csrfToken = getCsrfToken()
    if (csrfToken) headers['x-csrf-token'] = csrfToken

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      throw new Error(data?.error || `Failed to ${action} source app ${app.displayName || app.appId}`)
    }
  }

  const verb = action === 'quarantine' ? 'quarantined' : 'deleted'
  return `${apps.length} source app${apps.length === 1 ? '' : 's'} ${verb}.`
}

export async function handleExportSolution(
  solution: { solutionid?: string; solutionidunique?: string; uniquename: string; friendlyname: string },
  managed: boolean,
  instanceUrl: string,
  setExportingStates: (updater: (prev: Record<string, any>) => Record<string, any>) => void
  , targetEnvironmentOrgUrl?: string
  , sourceEnvironmentId?: string
  , sourceAppAction: SourceAppAction = 'keep'
): Promise<void> {
  const solutionKey = `${solution.uniquename}_${managed ? 'managed' : 'unmanaged'}`

  setExportingStates(prev => ({ ...prev, [solutionKey]: { status: 'initiating', progress: 0 } }))

  try {
    // Step 1: Initiate the export
    const exportUrl = `/api/power-platform/dataverse/solutions/export?instanceUrl=${encodeURIComponent(instanceUrl)}&solutionName=${encodeURIComponent(solution.uniquename)}&managed=${managed}`
    const exportRes = await fetch(exportUrl, { method: 'POST' })
    const exportData = await exportRes.json()

    if (!exportRes.ok) {
      throw new Error(exportData.error || 'Failed to initiate export')
    }

    const { asyncOperationId, exportJobId } = exportData

    setExportingStates(prev => ({ ...prev, [solutionKey]: { status: 'exporting', progress: 25, asyncOperationId, exportJobId } }))

    // Step 2: Poll for completion
    let isComplete = false
    let attempts = 0
    const maxAttempts = 60 // 5 minutes max

    while (!isComplete && attempts < maxAttempts) {
      await new Promise(resolve => setTimeout(resolve, 5000)) // Wait 5 seconds between polls

      const statusUrl = `/api/power-platform/dataverse/solutions/export/status?instanceUrl=${encodeURIComponent(instanceUrl)}&asyncOperationId=${encodeURIComponent(asyncOperationId)}`
      const statusRes = await fetch(statusUrl)
      const statusData = await statusRes.json()

      if (!statusRes.ok) {
        throw new Error(statusData.error || 'Failed to check export status')
      }

      const progress = Math.min(25 + (statusData.percentComplete || 0) * 0.5, 75)
      setExportingStates(prev => ({ ...prev, [solutionKey]: { ...prev[solutionKey], progress } }))

      if (statusData.isComplete) {
        if (!statusData.isSuccessful) {
          throw new Error(statusData.message || 'Export failed')
        }
        isComplete = true
      }

      attempts++
    }

    if (!isComplete) {
      throw new Error('Export timed out. Please try again.')
    }

    setExportingStates(prev => ({ ...prev, [solutionKey]: { ...prev[solutionKey], status: 'downloading', progress: 80 } }))

    // Step 3: Download the solution file
    const downloadUrl = `/api/power-platform/dataverse/solutions/export/download?instanceUrl=${encodeURIComponent(instanceUrl)}&exportJobId=${encodeURIComponent(exportJobId)}&solutionName=${encodeURIComponent(solution.uniquename)}&managed=${managed}`
    const downloadRes = await fetch(downloadUrl)
    const downloadData = await downloadRes.json()

    if (!downloadRes.ok) {
      throw new Error(downloadData.error || 'Failed to download solution')
    }

    setExportingStates(prev => ({ ...prev, [solutionKey]: { ...prev[solutionKey], status: 'ready', progress: 100, downloadData } }))

    const base64Data = downloadData.solutionFileData
    const filename = downloadData.filename

    if (targetEnvironmentOrgUrl) {
      // ── Direct environment-to-environment deploy (no Power Automate) ──────
      setExportingStates(prev => ({ ...prev, [solutionKey]: { ...prev[solutionKey], status: 'importing', progress: 85 } }))

      // Step 4: Initiate import on the target environment
      const importJobId = crypto.randomUUID()
      const importInitRes = await fetch('/api/power-platform/dataverse/solutions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl: targetEnvironmentOrgUrl,
          customizationFile: base64Data,
          importJobId,
          overwriteUnmanagedCustomizations: true,
          publishWorkflows: true,
        }),
      })
      const importInitData = await importInitRes.json()

      if (!importInitRes.ok) {
        const errorKind = importInitData.errorKind as string | undefined
        const connectionReferences = Array.isArray(importInitData.connectionReferences)
          ? (importInitData.connectionReferences as string[])
          : []

        if (errorKind === 'target_access_denied') {
          throw new Error(
            `Your account does not have access to the target environment.\n\n` +
            `To fix this, ask an administrator of the target environment to add you as a user with a security role that can import solutions (for example System Administrator).\n\n` +
            `Dataverse error code: ${importInitData.errorCode ?? 'not provided'}`
          )
        }

        if (errorKind === 'missing_connection_references') {
          const namesList = connectionReferences.length > 0 ? connectionReferences.join(', ') : 'not reported by Dataverse'
          throw new Error(
            `This solution requires connection references that don't exist in the target environment.\n\n` +
            `Missing connection references: ${namesList}\n\n` +
            `To fix this:\n` +
            `1. Open the target environment in Power Apps (make.powerapps.com)\n` +
            `2. Go to Solutions and create a new solution\n` +
            `3. Add the required connections (e.g. Dataverse, custom connectors) inside that solution\n` +
            `4. The connection references will be created automatically when you add connections\n\n` +
            `Alternatively, import the solution manually in the Power Apps maker portal where it will prompt you to map connection references interactively.`
          )
        }

        if (errorKind === 'missing_dependencies') {
          throw new Error(
            `The target environment is missing components this solution depends on. Import the required solutions first, then deploy again.`
          )
        }

        throw new Error(
          importInitData.error
            ? `${importInitData.error}${importInitData.errorCode ? ` (${importInitData.errorCode})` : ''}`
            : 'Failed to initiate solution import on target environment'
        )
      }

      const { asyncOperationId: importOpId } = importInitData

      // Step 5: Poll import status
      let importComplete = false
      let importAttempts = 0
      const importMaxAttempts = 72 // 6 minutes max

      while (!importComplete && importAttempts < importMaxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 5000))

        const importStatusRes = await fetch(
          `/api/power-platform/dataverse/solutions/import/status?instanceUrl=${encodeURIComponent(targetEnvironmentOrgUrl)}&asyncOperationId=${encodeURIComponent(importOpId)}&importJobId=${encodeURIComponent(importJobId)}`
        )
        const importStatusData = await importStatusRes.json()

        if (!importStatusRes.ok) {
          throw new Error(importStatusData.error || 'Failed to check import status')
        }

        if (typeof importStatusData.percentComplete === 'number') {
          const importProgress = Math.min(85 + importStatusData.percentComplete * 0.1, 95)
          setExportingStates(prev => ({ ...prev, [solutionKey]: { ...prev[solutionKey], progress: importProgress } }))
        }

        if (importStatusData.isComplete) {
          if (!importStatusData.isSuccessful) {
            throw new Error(importStatusData.message || 'Solution import failed on target environment')
          }
          importComplete = true
        }

        importAttempts++
      }

      if (!importComplete) {
        throw new Error('Import timed out after 6 minutes. The solution may still be importing — check the target environment.')
      }

      let sourceAppMessage: string | null = null
      let sourceAppWarning: string | null = null
      if (sourceAppAction !== 'keep') {
        setExportingStates(prev => ({ ...prev, [solutionKey]: { ...prev[solutionKey], status: 'source-app-action', progress: 95 } }))
        try {
          sourceAppMessage = await applySourceAppAction(sourceAppAction, instanceUrl, sourceEnvironmentId, solution)
        } catch (sourceAppError) {
          sourceAppWarning = sourceAppError instanceof Error ? sourceAppError.message : String(sourceAppError)
        }
      }
      const deployDetails: { label: string; value: string }[] = [
        { label: 'Solution', value: solution.friendlyname || solution.uniquename },
        { label: 'Package', value: filename },
      ]
      if (sourceAppMessage) {
        deployDetails.push({ label: 'Source apps', value: sourceAppMessage })
      }
      showResultDialog({
        type: 'success',
        title: 'Solution deployed',
        message: `"${solution.friendlyname || solution.uniquename}" was successfully deployed to the target environment.`,
        details: deployDetails,
        warning: sourceAppWarning ? `Source app action failed: ${sourceAppWarning}` : undefined,
      })
    } else {
      // ── Export-only: trigger a browser download ────────────────────────────
      const blob = await fetch(`data:application/zip;base64,${base64Data}`).then(r => r.blob())
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    }

    // Clear the export state after a delay
    setTimeout(() => {
      setExportingStates(prev => {
        const newState = { ...prev }
        delete newState[solutionKey]
        return newState
      })
    }, 3000)

  } catch (e) {
    console.error('Export solution error:', e)
    setExportingStates(prev => ({ 
      ...prev, 
      [solutionKey]: { 
        status: 'error', 
        error: e instanceof Error ? e.message : String(e), 
        progress: 0 
      } 
    }))
    showResultDialog({
      type: 'error',
      title: 'Solution export failed',
      message: 'We couldn\u2019t finish exporting this solution. Please review the details below and try again.',
      details: [{ label: 'Reason', value: e instanceof Error ? e.message : String(e) }],
    })

    // Clear error state after delay
    setTimeout(() => {
      setExportingStates(prev => {
        const newState = { ...prev }
        delete newState[solutionKey]
        return newState
      })
    }, 5000)
  }
}

// AI Analyze solution
export async function handleAnalyzeSolution(
  solution: { uniquename: string; friendlyname?: string },
  managed: boolean,
  instanceUrl: string,
  setAnalyzingStates: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  setAnalysisModal: (modal: AnalysisModalState) => void
): Promise<void> {
  const analysisKey = `${solution.uniquename}_${managed ? 'managed' : 'unmanaged'}_analysis`

  setAnalyzingStates(prev => ({ ...prev, [analysisKey]: { status: 'analyzing', progress: 0 } }))

  try {
    // Call the AI analysis endpoint (with extended timeout for large solutions)
    const analyzeUrl = `/api/power-platform/solutions/analyze`
    const controller = new AbortController()
    // Set timeout to 12 minutes (720 seconds) - backend times out at 10 minutes
    const timeout = setTimeout(() => controller.abort(), 720000)

    const analyzeRes = await fetch(analyzeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instanceUrl,
        solutionName: solution.uniquename,
        solutionDisplayName: solution.friendlyname || solution.uniquename,
        managed
      }),
      signal: controller.signal
    })

    clearTimeout(timeout)

    const analyzeData = await analyzeRes.json()

    if (!analyzeRes.ok) {
      // Provide more specific error messages
      const errorMsg = analyzeData.error || 'Failed to analyze solution'
      if (analyzeRes.status === 408) {
        throw new Error(errorMsg)
      } else if (analyzeRes.status === 401) {
        throw new Error(`Authorization failed. Please sign out and sign back in to refresh your session.\n\nDetails: ${errorMsg}`)
      } else if (analyzeRes.status === 502 && analyzeData.stage !== 'export') {
        throw new Error(`The AI service returned an error. Check that AZURE_ENDPOINT and AZURE_AI_DEPLOYMENT environment variables point to a valid, accessible model deployment.\n\nDetails: ${errorMsg}`)
      } else {
        throw new Error(errorMsg)
      }
    }

    // Update state to show success
    setAnalyzingStates(prev => ({ ...prev, [analysisKey]: { status: 'complete', progress: 100 } }))

    // Open the analysis modal with results. `analysis` is null when the
    // deterministic findings succeeded but the AI summary did not.
    setAnalysisModal({
      open: true,
      analysis: analyzeData.analysis ?? '',
      metadata: analyzeData.metadata,
      loading: false,
      error: analyzeData.analysis ? null : (analyzeData.analysisError ?? null)
    })

    // Clear analysis state after a delay
    setTimeout(() => {
      setAnalyzingStates(prev => {
        const newState = { ...prev }
        delete newState[analysisKey]
        return newState
      })
    }, 3000)

  } catch (e) {
    console.error('AI Analyze solution error:', e)
    const errorMsg = e instanceof Error && e.name === 'AbortError'
      ? 'Request timed out after 12 minutes. The solution may be too large to analyze. Try a smaller solution or contact support.'
      : e instanceof Error ? e.message : String(e)
    setAnalyzingStates(prev => ({ ...prev, [analysisKey]: { status: 'error', error: errorMsg, progress: 0 } }))

    // Show error in modal
    setAnalysisModal({
      open: true,
      analysis: '',
      metadata: null,
      loading: false,
      error: errorMsg
    })

    // Clear error state after delay
    setTimeout(() => {
      setAnalyzingStates(prev => {
        const newState = { ...prev }
        delete newState[analysisKey]
        return newState
      })
    }, 5000)
  }
}

// Managed environment operations
export async function handleEnableManagedEnvironment(
  environmentId: string,
  environmentName: string,
  setManagedEnvOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void
): Promise<void> {
  setManagedEnvOps(prev => ({
    ...prev,
    [environmentId]: { status: 'enabling', error: null }
  }))

  try {
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/enable-managed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to enable managed environment')
    }

    setManagedEnvOps(prev => ({
      ...prev,
      [environmentId]: { status: 'enabled', error: null }
    }))

    showResultDialog({
      type: 'success',
      title: 'Managed Environment enabled',
      message: `"${environmentName}" is now a Managed Environment. Governance and monitoring features are active.`,
    })
    mutate()

    setTimeout(() => {
      setManagedEnvOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 3000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Enable managed environment error:', e)
    setManagedEnvOps(prev => ({
      ...prev,
      [environmentId]: { status: 'error', error: errorMsg }
    }))
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t enable Managed Environment',
      message: `We weren\u2019t able to enable Managed Environment for "${environmentName}".`,
      details: [{ label: 'Reason', value: errorMsg }],
    })
  }
}

export async function handleDisableManagedEnvironment(
  environmentId: string,
  environmentName: string,
  setManagedEnvOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void
): Promise<void> {
  setManagedEnvOps(prev => ({
    ...prev,
    [environmentId]: { status: 'disabling', error: null }
  }))

  try {
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/disable-managed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to disable managed environment')
    }

    setManagedEnvOps(prev => ({
      ...prev,
      [environmentId]: { status: 'disabled', error: null }
    }))

    showResultDialog({
      type: 'success',
      title: 'Managed Environment disabled',
      message: `"${environmentName}" is no longer a Managed Environment.`,
    })
    mutate()

    setTimeout(() => {
      setManagedEnvOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 3000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Disable managed environment error:', e)
    setManagedEnvOps(prev => ({
      ...prev,
      [environmentId]: { status: 'error', error: errorMsg }
    }))
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t disable Managed Environment',
      message: `We weren\u2019t able to disable Managed Environment for "${environmentName}".`,
      details: [{ label: 'Reason', value: errorMsg }],
    })
  }
}

// Environment state operations
export async function handleEnableEnvironment(
  environmentId: string,
  environmentName: string,
  setEnvStateOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void
): Promise<void> {
  setEnvStateOps(prev => ({
    ...prev,
    [environmentId]: { status: 'enabling', error: null }
  }))

  try {
    const res = await fetch('/api/power-platform/environments/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environmentId })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to enable environment')
    }

    setEnvStateOps(prev => ({
      ...prev,
      [environmentId]: { status: 'enabled', error: null }
    }))

    showResultDialog({
      type: 'success',
      title: 'Environment enabled',
      message: `"${environmentName}" is now enabled and available to users.`,
    })
    mutate()

    setTimeout(() => {
      setEnvStateOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 3000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Enable environment error:', e)
    setEnvStateOps(prev => ({
      ...prev,
      [environmentId]: { status: 'error', error: errorMsg }
    }))
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t enable environment',
      message: `We weren\u2019t able to enable "${environmentName}".`,
      details: [{ label: 'Reason', value: errorMsg }],
    })
  }
}

export async function handleDisableEnvironment(
  environmentId: string,
  environmentName: string,
  setEnvStateOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void,
  confirm: ConfirmFn
): Promise<void> {
  const confirmed = await confirm({
    title: `Disable "${environmentName}"?`,
    description: `This prevents all users from accessing "${environmentName}" (${environmentId}) and its resources until it's re-enabled. This is recoverable.`,
    destructive: true,
    confirmText: 'Disable',
  })

  if (!confirmed) return

  setEnvStateOps(prev => ({
    ...prev,
    [environmentId]: { status: 'disabling', error: null }
  }))

  try {
    const res = await fetch('/api/power-platform/environments/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environmentId })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to disable environment')
    }

    setEnvStateOps(prev => ({
      ...prev,
      [environmentId]: { status: 'disabled', error: null }
    }))

    showResultDialog({
      type: 'success',
      title: 'Environment disabled',
      message: `"${environmentName}" has been disabled. Users can no longer access it until it\u2019s re-enabled.`,
    })
    mutate()

    setTimeout(() => {
      setEnvStateOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 3000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Disable environment error:', e)
    setEnvStateOps(prev => ({
      ...prev,
      [environmentId]: { status: 'error', error: errorMsg }
    }))
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t disable environment',
      message: `We weren\u2019t able to disable "${environmentName}".`,
      details: [{ label: 'Reason', value: errorMsg }],
    })
  }
}

export async function handleDeleteEnvironment(
  environmentId: string,
  environmentName: string,
  setDeleteEnvOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void,
  confirm: ConfirmFn
): Promise<void> {
  const confirmed = await confirm({
    title: `Delete "${environmentName}"?`,
    description: `You are about to permanently delete "${environmentName}" (${environmentId}). This cannot be undone and will permanently delete all data, apps, flows, and customizations, and may affect dependent resources.`,
    destructive: true,
    confirmText: 'Delete environment',
    requireText: { label: `Type "${environmentName}" to confirm deletion`, expected: environmentName },
  })

  if (!confirmed) return

  setDeleteEnvOps(prev => ({
    ...prev,
    [environmentId]: { status: 'deleting', error: null }
  }))

  try {
    const res = await fetch('/api/power-platform/environments/delete', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environmentId })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to delete environment')
    }

    setDeleteEnvOps(prev => ({
      ...prev,
      [environmentId]: { status: 'deleted', error: null }
    }))

    showResultDialog({
      type: 'success',
      title: 'Environment deleted',
      message: `"${environmentName}" has been permanently deleted along with its apps, flows, and data.`,
    })
    mutate()

    setTimeout(() => {
      setDeleteEnvOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 3000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Delete environment error:', e)
    setDeleteEnvOps(prev => ({
      ...prev,
      [environmentId]: { status: 'error', error: errorMsg }
    }))
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t delete environment',
      message: `We weren\u2019t able to delete "${environmentName}".`,
      details: [{ label: 'Reason', value: errorMsg }],
    })
  }
}

// Backup operations
export async function handleCreateBackup(
  environmentId: string,
  environmentName: string,
  setBackupOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  confirm: ConfirmFn,
  label?: string
): Promise<void> {
  let backupLabel = label?.trim()

  if (!backupLabel) {
    const typed = await confirm({
      title: `Create backup of "${environmentName}"?`,
      description: `This creates an on-demand backup of "${environmentName}" (${environmentId}). Existing data isn't changed; the backup is retained per your organization's backup policy.`,
      confirmText: 'Create backup',
      input: { label: 'Backup label', placeholder: 'e.g. Pre-migration snapshot', required: true },
    })
    if (!typed) return
    backupLabel = typed.trim()
  }

  if (!backupLabel) {
    showResultDialog({
      type: 'warning',
      title: 'Backup cancelled',
      message: 'A label is required to create a backup. No changes were made.',
    })
    return
  }

  setBackupOps(prev => ({
    ...prev,
    [environmentId]: { loading: true, error: null, success: null }
  }))

  try {
    const csrfToken = document.cookie.match(/csrf-token=([^;]+)/)?.[1] ?? ''
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ label: backupLabel.trim() })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to create backup')
    }

    setBackupOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: null, success: `Backup "${backupLabel.trim()}" created successfully` }
    }))

    setTimeout(() => {
      setBackupOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 4000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Create backup error:', e)
    setBackupOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: errorMsg, success: null }
    }))
  }
}

export async function handleGetBackups(
  environmentId: string,
  environmentName: string,
  setBackupsList: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  setShowBackups: (updater: (prev: Record<string, any>) => Record<string, any>) => void
): Promise<void> {
  setBackupsList(prev => ({
    ...prev,
    [environmentId]: { loading: true, backups: [], error: null }
  }))

  setShowBackups(prev => ({ ...prev, [environmentId]: true }))

  try {
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/backups`)
    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to fetch backups')
    }

    setBackupsList(prev => ({
      ...prev,
      [environmentId]: { loading: false, backups: data.backups || [], error: null }
    }))

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Get backups error:', e)
    setBackupsList(prev => ({
      ...prev,
      [environmentId]: { loading: false, backups: [], error: errorMsg }
    }))
  }
}

export async function handleForceFailover(
  environmentId: string,
  environmentName: string,
  setFailoverOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void,
  confirm: ConfirmFn
): Promise<void> {
  const confirmed = await confirm({
    title: `Force failover for "${environmentName}"?`,
    description: `This switches "${environmentName}" (${environmentId}) to a secondary region and may cause brief downtime. Only use this during an outage.`,
    destructive: true,
    confirmText: 'Force failover',
  })

  if (!confirmed) return

  setFailoverOps(prev => ({
    ...prev,
    [environmentId]: { loading: true, error: null, success: null }
  }))

  try {
    const csrfToken = document.cookie.match(/csrf-token=([^;]+)/)?.[1] ?? ''
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/failover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ environmentId })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to force failover')
    }

    setFailoverOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: null, success: `Failover initiated for: ${environmentName}` }
    }))

    mutate()

    setTimeout(() => {
      setFailoverOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 4000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Force failover error:', e)
    setFailoverOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: errorMsg, success: null }
    }))
  }
}

// ─── Restore Environment ───────────────────────────────────────────────────

export async function handleRestoreEnvironment(
  environmentId: string,
  environmentName: string,
  restorePointDateTime: string,
  setRestoreOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void
): Promise<void> {
  setRestoreOps(prev => ({
    ...prev,
    [environmentId]: { loading: true, error: null, success: null }
  }))

  try {
    const csrfToken = document.cookie.match(/csrf-token=([^;]+)/)?.[1] ?? ''
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ restorePointDateTime })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to restore environment')
    }

    setRestoreOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: null, success: `Restore initiated for "${environmentName}"` }
    }))

    setTimeout(() => {
      setRestoreOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 5000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Restore environment error:', e)
    setRestoreOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: errorMsg, success: null }
    }))
  }
}

// ─── Copy Environment ──────────────────────────────────────────────────────

export async function handleCopyEnvironment(
  environmentId: string,
  environmentName: string,
  targetEnvironmentId: string,
  copyType: 'MinimalCopy' | 'FullCopy',
  setCopyOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void
): Promise<void> {
  setCopyOps(prev => ({
    ...prev,
    [environmentId]: { loading: true, error: null, success: null }
  }))

  try {
    const csrfToken = document.cookie.match(/csrf-token=([^;]+)/)?.[1] ?? ''
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/copy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ targetEnvironmentId, copyType })
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to copy environment')
    }

    setCopyOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: null, success: `Copy to target environment initiated from "${environmentName}"` }
    }))

    setTimeout(() => {
      setCopyOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 5000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Copy environment error:', e)
    setCopyOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: errorMsg, success: null }
    }))
  }
}

// ─── Reset Environment ─────────────────────────────────────────────────────

export async function handleResetEnvironment(
  environmentId: string,
  environmentName: string,
  setResetOps: (updater: (prev: Record<string, any>) => Record<string, any>) => void,
  mutate: () => void,
  confirm: ConfirmFn
): Promise<void> {
  const confirmed = await confirm({
    title: `Reset "${environmentName}"?`,
    description: `This removes ALL customizations, apps, flows, and data from "${environmentName}" (${environmentId}) and returns it to a clean state. This cannot be undone.`,
    destructive: true,
    confirmText: 'Reset',
    requireText: { label: `Type "${environmentName}" to confirm reset`, expected: environmentName },
  })
  if (!confirmed) return

  setResetOps(prev => ({
    ...prev,
    [environmentId]: { loading: true, error: null, success: null }
  }))

  try {
    const csrfToken = document.cookie.match(/csrf-token=([^;]+)/)?.[1] ?? ''
    const res = await fetch(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({})
    })

    const data = await res.json()

    if (!res.ok) {
      throw new Error(data.error || 'Failed to reset environment')
    }

    setResetOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: null, success: `Reset initiated for "${environmentName}"` }
    }))

    mutate()

    setTimeout(() => {
      setResetOps(prev => {
        const newState = { ...prev }
        delete newState[environmentId]
        return newState
      })
    }, 5000)

  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e)
    console.error('Reset environment error:', e)
    setResetOps(prev => ({
      ...prev,
      [environmentId]: { loading: false, error: errorMsg, success: null }
    }))
  }
}
