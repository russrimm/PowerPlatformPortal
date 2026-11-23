'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ManagedApp, ManagedAppDetail, ManagedAppsConfiguration } from '@/lib/managed-apps/contracts'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import {
  appSchema, canSubmitDeployment, catalogSchema, configurationSchema, detailSchema, errorNotice, isActive,
  ManagedAppsRequestError, request,
} from './api'

export interface DeploymentReview {
  id: string
  revision: string
  environmentId: string
  environmentName: string
  displayName: string
}

interface GenerationRequest {
  requestId: string
  environmentId: string
  prompt: string
  generationClaimed?: boolean
}

export function useManagedApps() {
  const [config, setConfig] = useState<ManagedAppsConfiguration | null>(null)
  const [apps, setApps] = useState<ManagedApp[] | null>(null)
  const [detail, setDetail] = useState<ManagedAppDetail | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [review, setReview] = useState<DeploymentReview | null>(null)
  const [overviewError, setOverviewError] = useState('')
  const [overviewFailure, setOverviewFailure] = useState<{ status: number; code: string } | null>(null)
  const [detailError, setDetailError] = useState('')
  const [operationError, setOperationError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [operation, setOperation] = useState<'generate' | 'deploy' | null>(null)
  const [locked, setLocked] = useState(false)
  const [pendingGeneration, setPendingGeneration] = useState<GenerationRequest | null>(null)
  const scope = useRef(0)
  const scopeLocked = useRef(false)
  const selected = useRef<string | null>(null)
  const busy = useRef(false)
  const controllers = useRef(new Set<AbortController>())
  const overviewRead = useRef<AbortController | null>(null)
  const detailRead = useRef<AbortController | null>(null)
  const overviewSequence = useRef(0)
  const detailSequence = useRef(0)
  const configRef = useRef<ManagedAppsConfiguration | null>(null)

  const applyConfig = useCallback((next: ManagedAppsConfiguration) => {
    configRef.current = next
    setConfig(next)
    setReview(current => current && next.worker?.environmentId === current.environmentId
      && next.configured && next.worker.signedIn ? current : null)
  }, [])

  const acceptDetail = useCallback((next: ManagedAppDetail & { auditWarning?: boolean }) => {
    setDetail(next)
    setDetailError('')
    setApps(current => [next, ...(current ?? []).filter(app => app.id !== next.id)])
    if (next.auditWarning) setNotice('The app result was saved, but completion audit recording needs operator attention.')
  }, [])

  const acceptCatalog = useCallback((next: ManagedApp[]) => {
    setApps(next)
    setDetail(current => {
      const latest = current && next.find(app => app.id === current.id)
      return current && latest && latest.revision === current.revision
        && latest.environmentId === current.environmentId ? { ...current, ...latest } : current
    })
    setReview(current => current && next.some(app => app.id === current.id
      && app.revision === current.revision && app.environmentId === current.environmentId
      && canSubmitDeployment(app)) ? current : null)
  }, [])

  const loadDetail = useCallback(async (id: string, keepKnown = false) => {
    if (scopeLocked.current) return
    detailRead.current?.abort()
    const controller = new AbortController()
    detailRead.current = controller
    controllers.current.add(controller)
    const version = ++detailSequence.current
    const epoch = scope.current
    selected.current = id
    setSelectedId(id)
    setReview(null)
    setDetailLoading(true)
    if (!keepKnown) { setDetail(null); setDetailError('') }
    try {
      const next = await request(`/api/managed-apps/${id}`, detailSchema, { signal: controller.signal })
      if (controller.signal.aborted || version !== detailSequence.current || epoch !== scope.current) return
      if (next.id !== id) throw new Error('Unexpected app identity')
      acceptDetail(next)
    } catch (error) {
      if (!controller.signal.aborted && version === detailSequence.current && epoch === scope.current) {
        setDetailError(errorNotice(error, 'Unable to refresh this app. Any displayed source and status are stale; retry before deploying.'))
      }
    } finally {
      controllers.current.delete(controller)
      if (version === detailSequence.current && epoch === scope.current) setDetailLoading(false)
    }
  }, [acceptDetail])

  const loadOverview = useCallback(async (statusOnly = false) => {
    if (scopeLocked.current) return
    overviewRead.current?.abort()
    const controller = new AbortController()
    overviewRead.current = controller
    controllers.current.add(controller)
    const version = ++overviewSequence.current
    const epoch = scope.current
    setLoading(true)
    try {
      let configured = configRef.current?.configured
      if (!statusOnly) {
        const next = await request('/api/managed-apps/config', configurationSchema, { signal: controller.signal })
        if (controller.signal.aborted || version !== overviewSequence.current || epoch !== scope.current) return
        applyConfig(next)
        configured = next.configured
      }
      if (configured) {
        const catalog = await request('/api/managed-apps', catalogSchema, { signal: controller.signal })
        if (controller.signal.aborted || version !== overviewSequence.current || epoch !== scope.current) return
        acceptCatalog(catalog.apps)
      }
      setOverviewError('')
      setOverviewFailure(null)
    } catch (error) {
      if (!controller.signal.aborted && version === overviewSequence.current && epoch === scope.current) {
        setOverviewError(errorNotice(error, 'Unable to refresh worker configuration or catalog. Any displayed data is stale; retry before continuing.'))
        setOverviewFailure(error instanceof ManagedAppsRequestError
          ? { status: error.status, code: error.code } : { status: 0, code: '' })
        setReview(null)
      }
    } finally {
      controllers.current.delete(controller)
      if (version === overviewSequence.current && epoch === scope.current) setLoading(false)
    }
  }, [applyConfig, acceptCatalog])

  useEffect(() => {
    scopeLocked.current = false
    void loadOverview()
    const invalidate = () => {
      scope.current++
      scopeLocked.current = true
      for (const controller of controllers.current) controller.abort()
      controllers.current.clear()
    }
    const tenantChanged = () => {
      invalidate()
      selected.current = null
      setLocked(true)
      setConfig(null)
      setApps(null)
      setDetail(null)
      setReview(null)
      setPrompt('')
      setPendingGeneration(null)
    }
    window.addEventListener(TENANT_SWITCH_STARTED, tenantChanged)
    return () => {
      invalidate()
      window.removeEventListener(TENANT_SWITCH_STARTED, tenantChanged)
    }
  }, [loadOverview])

  const active = apps ? apps.some(app => isActive(app.status)) : Boolean(detail && isActive(detail.status))
  useEffect(() => {
    if (!active || locked || operation || review || overviewError || detailError) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const schedule = () => {
      if (!stopped && document.visibilityState === 'visible') timer = setTimeout(tick, 2000)
    }
    const tick = async () => {
      if (document.visibilityState !== 'visible' || stopped) return
      await loadOverview(true)
      schedule()
    }
    const visibilityChanged = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'hidden') {
        overviewRead.current?.abort()
      } else { void tick() }
    }
    document.addEventListener('visibilitychange', visibilityChanged)
    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [active, locked, operation, review, overviewError, detailError, loadOverview])

  const refresh = useCallback(async () => {
    await loadOverview()
  }, [loadOverview])

  async function reconcile(id: string, controller: AbortController, epoch: number): Promise<boolean> {
    try {
      const recovered = await request(`/api/managed-apps/${id}`, detailSchema, { signal: controller.signal })
      if (controller.signal.aborted || epoch !== scope.current || recovered.id !== id) return false
      selected.current = id
      setSelectedId(id)
      acceptDetail(recovered)
      if (!recovered.auditWarning) setNotice('Recovered the persisted app result. Review its current status before taking another action.')
      return true
    } catch {
      if (controller.signal.aborted || epoch !== scope.current) return false
      try {
        const catalog = await request('/api/managed-apps', catalogSchema, { signal: controller.signal })
        if (controller.signal.aborted || epoch !== scope.current) return false
        acceptCatalog(catalog.apps)
      } catch {
        if (!controller.signal.aborted && epoch === scope.current) {
          setOverviewError('Reconciliation could not refresh the catalog. Displayed data is stale.')
        }
      }
      return false
    }
  }

  async function reconcileStatus(id: string, controller: AbortController, epoch: number): Promise<boolean> {
    try {
      const catalog = await request('/api/managed-apps', catalogSchema, { signal: controller.signal })
      if (controller.signal.aborted || epoch !== scope.current) return false
      acceptCatalog(catalog.apps)
      if (!catalog.apps.some(app => app.id === id)) return false
      setDetailError('')
      setNotice('Recovered the persisted app status. Review its current outcome before taking another action.')
      return true
    } catch {
      if (!controller.signal.aborted && epoch === scope.current) {
        setOverviewError('Reconciliation could not refresh the catalog. Displayed data is stale.')
      }
      return false
    }
  }

  async function generate() {
    const worker = configRef.current?.worker
    if (busy.current || scopeLocked.current || pendingGeneration?.generationClaimed || !worker?.signedIn || loading || overviewError
      || !configRef.current?.generationConfigured || prompt.trim().length < 10 || prompt.length > 8000) return
    const input: GenerationRequest = pendingGeneration ?? { requestId: crypto.randomUUID(), environmentId: worker.environmentId, prompt: prompt.trim() }
    if (input.environmentId !== worker.environmentId) {
      setOperationError('The worker environment changed. Reconcile the previous request before starting a new app.')
      return
    }
    busy.current = true
    setOperation('generate')
    setPendingGeneration(input)
    setOperationError('')
    setNotice('')
    setReview(null)
    detailRead.current?.abort()
    overviewRead.current?.abort()
    detailSequence.current++
    overviewSequence.current++
    setDetailLoading(false)
    const controller = new AbortController()
    controllers.current.add(controller)
    const epoch = scope.current
    try {
      const next = await request('/api/managed-apps', detailSchema, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: input.requestId, environmentId: input.environmentId, prompt: input.prompt }), signal: controller.signal,
      })
      if (controller.signal.aborted || epoch !== scope.current) return
      if (next.id !== input.requestId || next.environmentId !== input.environmentId) throw new Error('Unexpected app scope')
      selected.current = next.id
      setSelectedId(next.id)
      acceptDetail(next)
      setPendingGeneration(null)
      if (!next.auditWarning) setNotice('Source generated and saved. Review the source and target before approving deployment.')
    } catch (error) {
      if (controller.signal.aborted || epoch !== scope.current) return
      if (!(error instanceof ManagedAppsRequestError) || error.generationClaimed) {
        setPendingGeneration({ ...input, generationClaimed: true })
      }
      setOperationError(errorNotice(error, 'Generation did not return a confirmed result. Checking the saved request; no automatic regeneration will occur.'))
      if (await reconcile(input.requestId, controller, epoch)) {
        setPendingGeneration(null)
        if (!(error instanceof ManagedAppsRequestError) || error.status >= 500) setOperationError('')
      }
    } finally {
      controllers.current.delete(controller)
      if (epoch === scope.current) { busy.current = false; setOperation(null) }
    }
  }

  async function reconcileGeneration() {
    if (!pendingGeneration || busy.current || scopeLocked.current) return
    busy.current = true
    setOperation('generate')
    const epoch = scope.current
    const controller = new AbortController()
    controllers.current.add(controller)
    try {
      if (await reconcile(pendingGeneration.requestId, controller, epoch)) {
        setPendingGeneration(null)
        setOperationError('')
      }
    } finally {
      controllers.current.delete(controller)
      if (epoch === scope.current) { busy.current = false; setOperation(null) }
    }
  }

  function startNewGeneration() {
    if (busy.current || scopeLocked.current) return
    setPendingGeneration(null)
    setOperationError('')
    setNotice('A new request can incur another model charge. The previous request is not automatically retried.')
  }

  const sourceChanged = Boolean(detail && apps && !apps.some(app => app.id === detail.id
    && app.revision === detail.revision && app.environmentId === detail.environmentId))
  const sourceError = detailError || (sourceChanged
    ? 'The saved source no longer matches the current catalog. Select the app again to review its current source before deploying.' : '')
  const canDeploy = Boolean(detail && !locked && !loading && !detailLoading && !overviewError && !sourceError
    && !operation && !pendingGeneration && config?.configured && config.worker?.signedIn
    && detail.environmentId === config.worker.environmentId && canSubmitDeployment(detail))

  function prepareDeploy() {
    if (!canDeploy || !detail || !config?.worker) return
    setReview({
      id: detail.id, revision: detail.revision, environmentId: detail.environmentId,
      environmentName: config.worker.environmentName, displayName: detail.displayName,
    })
  }

  async function deploy(snapshot: DeploymentReview) {
    if (!canDeploy || busy.current || scopeLocked.current || selected.current !== snapshot.id
      || detail?.revision !== snapshot.revision || detail.environmentId !== snapshot.environmentId) return
    busy.current = true
    setOperation('deploy')
    setOperationError('')
    setNotice('')
    setReview(null)
    const controller = new AbortController()
    controllers.current.add(controller)
    const epoch = scope.current
    let dispatched = false
    try {
      const current = await request('/api/managed-apps/config', configurationSchema, { signal: controller.signal })
      if (controller.signal.aborted || epoch !== scope.current) return
      applyConfig(current)
      if (!current.configured || !current.worker?.signedIn || current.worker.environmentId !== snapshot.environmentId) {
        setOperationError('The worker target or connection changed. Deployment was not submitted. Refresh and review the current environment.')
        return
      }
      dispatched = true
      const next = await request(`/api/managed-apps/${snapshot.id}/deploy`, appSchema, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: snapshot.revision }), signal: controller.signal,
      })
      if (controller.signal.aborted || epoch !== scope.current) return
      if (next.id !== snapshot.id || next.environmentId !== snapshot.environmentId || next.revision !== snapshot.revision) {
        throw new Error('Unexpected deployment identity')
      }
      setApps(currentApps => [next, ...(currentApps ?? []).filter(app => app.id !== next.id)])
      setDetail(currentDetail => currentDetail?.id === next.id ? { ...currentDetail, ...next } : currentDetail)
      setNotice(next.auditWarning
        ? 'The deployment result was saved, but completion audit recording needs operator attention.'
        : 'Deployment request accepted. Follow the service-reported status below; acceptance is not completion.')
    } catch (error) {
      if (controller.signal.aborted || epoch !== scope.current) return
      setOperationError(errorNotice(error, 'Unable to confirm deployment submission. Reconcile the app status before trying another write.'))
      if (dispatched) {
        setDetailError('Deployment outcome needs reconciliation. The displayed status is stale; do not resubmit yet.')
        if (await reconcileStatus(snapshot.id, controller, epoch)
          && (!(error instanceof ManagedAppsRequestError) || error.status >= 500)) setOperationError('')
      } else {
        setOverviewError(errorNotice(error, 'Unable to verify the worker target. Deployment was not submitted.'))
        setOverviewFailure(error instanceof ManagedAppsRequestError
          ? { status: error.status, code: error.code } : { status: 0, code: '' })
      }
    } finally {
      controllers.current.delete(controller)
      if (epoch === scope.current) { busy.current = false; setOperation(null) }
    }
  }

  return {
    config, apps, detail, selectedId, prompt, setPrompt, review, setReview, loading, detailLoading,
    operation, locked, overviewError, overviewFailure, detailError: sourceError, operationError, notice, pendingGeneration,
    canDeploy, generate, refresh, loadDetail, prepareDeploy, deploy, reconcileGeneration, startNewGeneration,
  }
}
