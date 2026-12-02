'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { InformationCircleIcon, PlusIcon, ShieldCheckIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import { SECTIONS, TABS, sectionsForTab } from '@/lib/power-platform/purview/registry'
import {
  PURVIEW_TENANT_HOST,
  type AccountsPayload,
  type PurviewAccountRef,
  type PurviewSectionId,
  type PurviewTabId,
  type SectionPayload,
} from '@/lib/power-platform/purview/types'
import { TENANT_TARGET, parseAccountInput, toAccountRef } from '@/lib/power-platform/purview/validation'

import { fetchAccounts, loadSections, type FetchResult } from './api'
import AssetsPanel from './AssetsPanel'
import { FailureNotice, type ClientFailure } from './failure'
import OverviewPanel from './OverviewPanel'
import { IDLE_SECTION, SectionCard, type SectionState } from './SectionTable'

const CONCURRENCY = 4
const ACCOUNT_SECTIONS = SECTIONS.filter((section) => section.scope === 'account').map((section) => section.id)
const TENANT_SECTIONS = SECTIONS.filter((section) => section.scope === 'tenant').map((section) => section.id)

type SectionMap = Partial<Record<PurviewSectionId, SectionState>>

const inputClass =
  'rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)'

export default function PurviewClient() {
  const [accounts, setAccounts] = useState<AccountsPayload | null>(null)
  const [manual, setManual] = useState<PurviewAccountRef[]>([])
  const [accountKey, setAccountKey] = useState<string>(TENANT_TARGET.key)
  const [accountInput, setAccountInput] = useState('')
  const [accountError, setAccountError] = useState<string | null>(null)
  const [sections, setSections] = useState<SectionMap>({})
  const [pageFailure, setPageFailure] = useState<ClientFailure | null>(null)
  const [tab, setTab] = useState<PurviewTabId>('overview')
  const [refreshToken, setRefreshToken] = useState(0)
  const seen = useRef({ accounts: 0, tenant: 0, account: 0 })

  const onSection = useCallback((id: PurviewSectionId, result: FetchResult<SectionPayload>) => {
    if (!result.ok) {
      if (result.failure.kind !== 'failed') setPageFailure(result.failure)
      setSections((previous) => ({ ...previous, [id]: { payload: previous[id]?.payload ?? null, loading: false, failure: result.failure.kind === 'failed' ? result.failure : null } }))
      return
    }
    setPageFailure(null)
    setSections((previous) => ({ ...previous, [id]: { payload: result.data, loading: false, failure: null } }))
  }, [])

  const settle = useCallback((ids: readonly PurviewSectionId[]) => {
    setSections((previous) => {
      const next = { ...previous }
      for (const id of ids) if (next[id]?.loading) next[id] = { ...next[id]!, loading: false }
      return next
    })
  }, [])

  const load = useCallback((ids: readonly PurviewSectionId[], account: string, refresh: boolean, signal: AbortSignal) => {
    void loadSections({ ids, account, refresh, signal, limit: CONCURRENCY, onResult: onSection }).then((halted) => {
      if (halted && !signal.aborted) settle(ids)
    })
  }, [onSection, settle])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = refreshToken !== seen.current.accounts
    seen.current.accounts = refreshToken
    void (async () => {
      const result = await fetchAccounts(refresh, controller.signal)
      if (!result) return
      if (result.ok) setAccounts(result.data)
      else if (result.failure.kind !== 'failed') setPageFailure(result.failure)
    })()
    return () => controller.abort()
  }, [refreshToken])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = refreshToken !== seen.current.tenant
    seen.current.tenant = refreshToken
    load(TENANT_SECTIONS, TENANT_TARGET.key, refresh, controller.signal)
    return () => controller.abort()
  }, [load, refreshToken])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = refreshToken !== seen.current.account
    seen.current.account = refreshToken
    load(ACCOUNT_SECTIONS, accountKey, refresh, controller.signal)
    return () => controller.abort()
  }, [load, accountKey, refreshToken])

  const options = useMemo<PurviewAccountRef[]>(() => {
    const discovered = accounts?.accounts ?? [toAccountRef(TENANT_TARGET, 'tenant')]
    const known = new Set(discovered.map((account) => account.key))
    return [...discovered, ...manual.filter((account) => !known.has(account.key))]
  }, [accounts, manual])
  const selected = options.find((account) => account.key === accountKey) ?? options[0]

  // Loading flags are set where the change starts (not in an effect), so the effects only fetch.
  const markLoading = useCallback((ids: readonly PurviewSectionId[]) => {
    setSections((previous) => {
      const next = { ...previous }
      for (const id of ids) next[id] = { payload: previous[id]?.payload ?? null, loading: true, failure: null }
      return next
    })
  }, [])
  const selectAccount = (key: string) => {
    if (key === accountKey) return
    markLoading(ACCOUNT_SECTIONS)
    setAccountKey(key)
  }
  const refreshAll = () => {
    markLoading(SECTIONS.map((section) => section.id))
    setRefreshToken((value) => value + 1)
  }

  function addAccount() {
    const target = parseAccountInput(accountInput)
    if (!target) {
      setAccountError(`Enter a Purview account name, an account host, or an https URL on *.purview.azure.com or ${PURVIEW_TENANT_HOST}.`)
      return
    }
    setAccountError(null)
    setManual((previous) => (previous.some((account) => account.key === target.key) ? previous : [...previous, toAccountRef(target, 'manual')]))
    selectAccount(target.key)
    setAccountInput('')
  }

  const latest = useMemo(() => {
    const stamps = Object.values(sections).flatMap((state) => (state?.payload ? [state.payload.generatedAt] : []))
    return stamps.length ? stamps.sort().at(-1) ?? null : null
  }, [sections])
  const busy = Object.values(sections).some((state) => state?.loading)

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Microsoft Purview"
        icon={ShieldCheckIcon}
        accent="purple"
        description="Data Map, scans, glossary, lineage, and Unified Catalog from the Microsoft Purview data governance APIs. Read-only; every call runs as you, so you see only what your Purview roles allow."
        scope={selected ? `Account: ${selected.kind === 'tenant' ? 'tenant endpoint' : selected.name}` : undefined}
        updatedAt={latest}
        stale={Boolean(pageFailure && latest)}
        onRefresh={refreshAll}
        refreshing={busy}
      />

      <div role="note" className="portal-card flex gap-2 border border-(--portal-standard-border) p-4 text-xs text-(--portal-standard-muted)">
        <InformationCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-(--portal-standard-info-text)" aria-hidden="true" />
        <p>
          Microsoft is consolidating Purview data governance (classic Data Map and Unified Catalog) in Microsoft Fabric. New data governance
          accounts can no longer be created, and existing capabilities stay in maintenance mode through November 12, 2027. Purview data
          security and compliance are not affected. This page reads the data governance APIs only; the Unified Catalog APIs are public previews.{' '}
          <a href="https://aka.ms/DG-Deprecation" target="_blank" rel="noopener noreferrer" className="underline">Retirement announcement</a>.
        </p>
      </div>

      <div className="portal-card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="purview-account" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">Data Map account</label>
            <select id="purview-account" value={selected?.key ?? TENANT_TARGET.key} onChange={(event) => selectAccount(event.target.value)} className={inputClass}>
              {options.map((account) => (
                <option key={account.key} value={account.key}>
                  {account.kind === 'tenant' ? 'Tenant endpoint' : `${account.name}${account.location ? ` (${account.location})` : ''}`}
                </option>
              ))}
            </select>
          </div>
          <form onSubmit={(event) => { event.preventDefault(); addAccount() }} className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="purview-account-add" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">Use another account</label>
              <input
                id="purview-account-add"
                value={accountInput}
                onChange={(event) => setAccountInput(event.target.value)}
                maxLength={300}
                placeholder="account name or https://name.purview.azure.com"
                aria-describedby={accountError ? 'purview-account-error' : undefined}
                aria-invalid={accountError ? true : undefined}
                className={`${inputClass} w-72`}
              />
            </div>
            <button type="submit" className="portal-btn inline-flex items-center gap-1.5">
              <PlusIcon className="h-4 w-4" aria-hidden="true" />
              Use account
            </button>
          </form>
        </div>
        {accountError && <p id="purview-account-error" role="alert" className="text-xs text-(--portal-standard-danger-text)">{accountError}</p>}
        <p className="text-xs text-(--portal-standard-muted)">
          Data Map sections follow the selected account. Unified Catalog sections always use the tenant endpoint ({PURVIEW_TENANT_HOST}).
          Nothing you enter here is saved.
        </p>
      </div>

      {pageFailure && <FailureNotice failure={pageFailure} onRetry={refreshAll} busy={busy} />}

      <div role="tablist" aria-label="Purview areas" className="flex flex-wrap gap-2">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`purview-tab-${item.id}`}
            aria-controls="purview-panel"
            aria-selected={tab === item.id}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
            onKeyDown={(event) => {
              const index = TABS.findIndex((candidate) => candidate.id === item.id)
              const nextIndex = event.key === 'ArrowRight' ? (index + 1) % TABS.length
                : event.key === 'ArrowLeft' ? (index + TABS.length - 1) % TABS.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : null
              if (nextIndex === null) return
              event.preventDefault()
              const next = TABS[nextIndex].id
              setTab(next)
              document.getElementById(`purview-tab-${next}`)?.focus()
            }}
            className={`portal-btn ${tab === item.id ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <p className="-mt-2 text-sm text-(--portal-standard-muted)">{TABS.find((item) => item.id === tab)?.description}</p>

      <div id="purview-panel" role="tabpanel" aria-labelledby={`purview-tab-${tab}`} className="space-y-6">
        {tab === 'overview' && (
          <OverviewPanel sections={sections} accounts={accounts} selectedAccount={selected?.key ?? TENANT_TARGET.key} onOpenTab={setTab} />
        )}
        {tab === 'assets' && <AssetsPanel key={selected?.key ?? TENANT_TARGET.key} account={selected?.key ?? TENANT_TARGET.key} state={sections.assets ?? IDLE_SECTION} />}
        {tab !== 'overview' && tab !== 'assets' && sectionsForTab(tab).map((def) => (
          <SectionCard key={def.id} def={def} state={sections[def.id] ?? IDLE_SECTION} />
        ))}
      </div>
    </div>
  )
}
