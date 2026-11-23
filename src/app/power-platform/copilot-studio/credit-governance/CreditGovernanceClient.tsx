'use client'

import { ArrowPathIcon, ArrowTopRightOnSquareIcon, CreditCardIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import useSWR from 'swr'

import PageHeader from '@/app/components/PageHeader'
import { useConfirm } from '@/components/ui/use-confirm'

import AgentGovernancePanel from './components/AgentGovernancePanel'
import BulkAllocationPanel from './components/BulkAllocationPanel'
import EnvironmentAllocationPanel from './components/EnvironmentAllocationPanel'
import LicensingReportsPanel from './components/LicensingReportsPanel'
import { environmentIdFor, fetchGovernance, type Environment } from './governance'

const views = [
  { id: 'environment', label: 'Environment controls' },
  { id: 'agents', label: 'Agent usage & limits' },
  { id: 'bulk', label: 'Bulk allocation' },
  { id: 'reports', label: 'Licensing reports' },
] as const

export default function CreditGovernanceClient() {
  const params = useSearchParams()
  const pathname = usePathname()
  const confirm = useConfirm()
  const view = views.find((item) => item.id === params.get('view'))?.id ?? 'environment'
  const environmentId = params.get('environment') ?? ''
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const inventoryUrl = '/api/power-platform/environments'
  const { data, error, isLoading, mutate } = useSWR<{ value: Environment[] }, Error>(
    view === 'reports' ? null : inventoryUrl, fetchGovernance, { revalidateOnFocus: false, shouldRetryOnError: false }
  )
  const environments = data?.value ?? []
  const environment = environments.find((item) => environmentIdFor(item) === environmentId)

  useEffect(() => {
    setDirty(false)
    setSaving(false)
  }, [view, environmentId])

  useEffect(() => {
    if (!dirty && !saving) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, saving])

  function hrefFor(nextView: string, nextEnvironment = environmentId) {
    const next = new URLSearchParams(params.toString())
    next.set('view', nextView)
    if (nextEnvironment) next.set('environment', nextEnvironment)
    else next.delete('environment')
    next.delete('agent')
    return `${pathname}?${next}`
  }

  async function navigate(href: string) {
    if (saving) return
    if (dirty && !await confirm({
      title: 'Discard unsaved changes?',
      description: 'Changing this view or environment will discard your draft. No changes have been saved.',
      confirmText: 'Discard draft',
    })) return
    window.history.pushState(null, '', href)
  }

  async function reloadInventory() {
    setRefreshing(true)
    setRefreshError(null)
    try {
      await mutate(fetchGovernance<{ value: Environment[] }>(`${inventoryUrl}?nocache=1`), { revalidate: false })
    } catch (cause) {
      setRefreshError(cause instanceof Error ? cause.message : 'Unable to reload environments.')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div id="credit-governance-workspace" className="mx-auto min-w-0 max-w-7xl space-y-4 p-3 sm:p-5 lg:p-6">
      <PageHeader
        className="mb-0!"
        eyebrow="Copilot Studio"
        title="Copilot Credit Governance"
        description="Manage credit allocations, agent usage, and monthly limits."
        icon={CreditCardIcon}
        accent="teal"
        actions={
          <a href="https://admin.powerplatform.microsoft.com" target="_blank" rel="noopener noreferrer"
            className="portal-btn portal-btn-secondary portal-btn-sm">
            Open admin center
            <ArrowTopRightOnSquareIcon className="size-4 shrink-0" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        }
      />

      {view !== 'reports' && <section className="portal-card rounded-xl border p-4" aria-label="Governance scope">
        <div className="flex flex-wrap items-end gap-4">
          {view === 'bulk' ? (
            <div className="min-w-0 flex-1 basis-72 text-sm leading-6">
              <p className="font-semibold">Bulk scope: multiple environments</p>
              <p>Choose your targets below. Your single-environment selection does not filter this view.</p>
            </div>
          ) : <label className="min-w-0 flex-1 basis-72 text-sm font-medium">
            Environment
            <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={environmentId}
              disabled={isLoading || saving || refreshing}
              onChange={(event) => void navigate(hrefFor(view, event.target.value))}>
              <option value="">{isLoading ? 'Loading environments…' : 'Choose an environment'}</option>
              {environmentId && !environment && <option value={environmentId}>Unavailable environment: {environmentId}</option>}
              {environments.map((item) => (
                <option key={item.name} value={environmentIdFor(item)}>{item.properties?.displayName ?? environmentIdFor(item)}</option>
              ))}
            </select>
          </label>}
          <button type="button" className="portal-btn portal-btn-secondary" disabled={isLoading || refreshing || saving || dirty}
            onClick={() => void reloadInventory()}>
            <ArrowPathIcon className={`size-4 ${refreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
            {refreshing ? 'Reloading…' : 'Reload environments'}
          </button>
        </div>
        {view !== 'bulk' && <p className="mt-2 break-words text-sm">
          {environment ? `Environment ID: ${environmentId}` : 'Choose an environment. Agents and controls stay within this scope.'}
        </p>}
        {error && <p className="mt-3 text-sm" role="alert">Unable to load environments. {error.message}</p>}
        {refreshError && <p className="mt-3 text-sm" role="alert">Showing the last loaded environment list. {refreshError} Use Reload environments to retry.</p>}
        {!isLoading && !error && environments.length === 0 && <p className="mt-3 text-sm" role="status">No environments were returned for your account.</p>}
      </section>}

      <nav aria-label="Credit governance views" className="flex flex-wrap gap-2">
        {views.map((item) => (
          <Link key={item.id} href={hrefFor(item.id)} aria-current={view === item.id ? 'page' : undefined}
            aria-disabled={saving || undefined}
            className={`portal-btn ${view === item.id ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              if (view !== item.id) void navigate(hrefFor(item.id))
            }}>
            {item.label}
          </Link>
        ))}
      </nav>

      {view === 'reports' ? <LicensingReportsPanel /> : view === 'bulk' ? (
        <BulkAllocationPanel key="bulk" environments={environments} loading={isLoading || Boolean(error)}
          onDirtyChange={setDirty} onSavingChange={setSaving} />
      ) : environment ? (
        view === 'environment' ? (
          <EnvironmentAllocationPanel key={environmentId} environment={environment}
            onDirtyChange={setDirty} onSavingChange={setSaving} />
        ) : (
          <AgentGovernancePanel key={environmentId} environment={environment}
            onDirtyChange={setDirty} onSavingChange={setSaving} />
        )
      ) : (
        <section className="portal-card rounded-xl border px-6 py-12 text-center">
          <h2 className="text-lg font-semibold">{environmentId ? 'This environment is unavailable' : 'Start with an environment'}</h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-6">
            {environmentId ? 'Choose an available environment or reload the list. No controls are loaded for this target.'
              : view === 'agents' ? 'Select an environment to find its Classic and Modern Copilot Studio agents, inspect consumption, and set monthly limits.'
                : 'Select an environment to see its current allocation and configure what happens when capacity runs out.'}
          </p>
        </section>
      )}
    </div>
  )
}
