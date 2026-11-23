'use client'

import { useState, useEffect, useRef } from 'react'
import { XMarkIcon, MagnifyingGlassIcon, XCircleIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { fetcher } from '@/lib/apiClient'
import { describeCollectionError } from '@/lib/hooks/useCollection'

interface CreateEnvironmentModalProps {
  isOpen: boolean
  onClose: () => void
  onCreated: () => void
}

const LOCATIONS = [
  { value: 'unitedstates', label: 'United States' },
  { value: 'unitedstates2', label: 'United States 2' },
  { value: 'europe', label: 'Europe' },
  { value: 'asia', label: 'Asia' },
  { value: 'australia', label: 'Australia' },
  { value: 'canada', label: 'Canada' },
  { value: 'india', label: 'India' },
  { value: 'japan', label: 'Japan' },
  { value: 'unitedkingdom', label: 'United Kingdom' },
  { value: 'france', label: 'France' },
  { value: 'germany', label: 'Germany' },
  { value: 'southafrica', label: 'South Africa' },
  { value: 'switzerland', label: 'Switzerland' },
  { value: 'norway', label: 'Norway' },
  { value: 'uae', label: 'UAE' },
  { value: 'korea', label: 'Korea' },
  { value: 'brazil', label: 'Brazil' },
]

const ENVIRONMENT_SKUS = [
  { value: 'Production', label: 'Production' },
  { value: 'Sandbox', label: 'Sandbox' },
  { value: 'Developer', label: 'Developer' },
  { value: 'Trial', label: 'Trial' },
]

const CURRENCIES = [
  { value: 'USD', label: 'USD – US Dollar' },
  { value: 'EUR', label: 'EUR – Euro' },
  { value: 'GBP', label: 'GBP – British Pound' },
  { value: 'AUD', label: 'AUD – Australian Dollar' },
  { value: 'CAD', label: 'CAD – Canadian Dollar' },
  { value: 'JPY', label: 'JPY – Japanese Yen' },
  { value: 'INR', label: 'INR – Indian Rupee' },
  { value: 'BRL', label: 'BRL – Brazilian Real' },
  { value: 'CHF', label: 'CHF – Swiss Franc' },
  { value: 'NOK', label: 'NOK – Norwegian Krone' },
  { value: 'ZAR', label: 'ZAR – South African Rand' },
  { value: 'AED', label: 'AED – UAE Dirham' },
  { value: 'KRW', label: 'KRW – Korean Won' },
]

const LANGUAGES = [
  { value: '1033', label: 'English (United States)' },
  { value: '1031', label: 'German' },
  { value: '1034', label: 'Spanish' },
  { value: '1036', label: 'French' },
  { value: '1040', label: 'Italian' },
  { value: '1041', label: 'Japanese' },
  { value: '1042', label: 'Korean' },
  { value: '1046', label: 'Portuguese (Brazil)' },
  { value: '2052', label: 'Chinese (Simplified)' },
  { value: '1028', label: 'Chinese (Traditional)' },
  { value: '1049', label: 'Russian' },
  { value: '1081', label: 'Hindi' },
  { value: '1043', label: 'Dutch' },
  { value: '1053', label: 'Swedish' },
  { value: '1044', label: 'Norwegian' },
  { value: '1045', label: 'Polish' },
  { value: '1038', label: 'Hungarian' },
  { value: '1029', label: 'Czech' },
]

interface FormValues {
  displayName: string
  location: string
  environmentSku: string
  description: string
  domainName: string
  securityGroupId: string
  addDataverse: boolean
  currencyCode: string
  languageLcid: string
}

const DEFAULT_FORM: FormValues = {
  displayName: '',
  location: 'unitedstates',
  environmentSku: 'Sandbox',
  description: '',
  domainName: '',
  securityGroupId: '',
  addDataverse: true,
  currencyCode: 'USD',
  languageLcid: '1033',
}

interface Group {
  id: string
  displayName: string
  description: string | null
  mail: string | null
  securityEnabled: boolean
}

function SecurityGroupPicker({
  value,
  onChange,
}: {
  value: string
  onChange: (id: string, displayName: string) => void
}) {
  const [query, setQuery] = useState('')
  const [selectedName, setSelectedName] = useState('')
  const [results, setResults] = useState<Group[]>([])
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  function handleSearch(q: string) {
    setQuery(q)
    setSelectedName('')
    setSearchError(null)
    onChange('', '')
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (!q.trim()) { setResults([]); setOpen(false); return }
    debounceRef.current = setTimeout(async () => {
      setLoading(true)
      setOpen(true)
      setSearchError(null)
      try {
        const data = await fetcher<{ groups?: Group[] }>(`/api/groups?search=${encodeURIComponent(q.trim())}`)
        setResults(data.groups ?? [])
      } catch (e) {
        // A failed search must not read as "No security groups found".
        setResults([])
        setSearchError(describeCollectionError(e, 'security groups').message)
      } finally {
        setLoading(false)
      }
    }, 300)
  }

  function handleSelect(group: Group) {
    setQuery(group.displayName)
    setSelectedName(group.displayName)
    setOpen(false)
    setResults([])
    onChange(group.id, group.displayName)
  }

  function handleClear() {
    setQuery('')
    setSelectedName('')
    setResults([])
    setOpen(false)
    onChange('', '')
  }

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-(--portal-standard-muted)" />
        <input
          aria-label="Search environment group"
          type="text"
          value={query}
          onChange={e => handleSearch(e.target.value)}
          onFocus={() => { if (results.length > 0) setOpen(true) }}
          placeholder="Search by group name…"
          className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white pl-9 pr-8 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
        />
        {query && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-(--portal-standard-muted) hover:text-(--portal-standard-muted)"
            aria-label="Clear environment group"
          >
            <XCircleIcon className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Selected group ID pill */}
      {value && selectedName && (
        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-(--portal-standard-muted)">
          <span className="font-mono bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded px-2 py-0.5 text-(--portal-standard-text) select-all">
            {value}
          </span>
        </div>
      )}

      {/* Dropdown */}
      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) shadow-lg max-h-56 overflow-y-auto">
          {loading && (
            <div className="px-4 py-3 text-sm text-(--portal-standard-muted) flex items-center gap-2">
              <svg className="animate-spin h-4 w-4 text-(--portal-standard-info-text)" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              Searching…
            </div>
          )}
          {!loading && searchError && (
            <div role="alert" className="px-4 py-3 text-sm text-(--portal-standard-danger-text)">{searchError}</div>
          )}
          {!loading && !searchError && results.length === 0 && (
            <div className="px-4 py-3 text-sm text-(--portal-standard-muted)">No security groups found.</div>
          )}
          {!loading && results.map(g => (
            <button
              key={g.id}
              type="button"
              onClick={() => handleSelect(g)}
              className="w-full text-left px-4 py-2.5 hover:bg-(--portal-standard-info-bg) transition-colors border-b border-(--portal-standard-border) last:border-0"
            >
              <div className="text-sm font-medium text-(--portal-standard-text) dark:text-white">{g.displayName}</div>
              {g.description && (
                <div className="text-xs text-(--portal-standard-muted) truncate">{g.description}</div>
              )}
              {g.mail && (
                <div className="text-xs text-(--portal-standard-muted) truncate">{g.mail}</div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function CreateEnvironmentModal({
  isOpen,
  onClose,
  onCreated,
}: CreateEnvironmentModalProps) {
  const [form, setForm] = useState<FormValues>(DEFAULT_FORM)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!isOpen) return null

  function handleClose() {
    if (submitting) return
    setForm(DEFAULT_FORM)
    setError(null)
    onClose()
  }

  function setField<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setForm(prev => ({ ...prev, [key]: value }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    if (!form.displayName.trim()) {
      setError('Display name is required.')
      return
    }

    setSubmitting(true)
    try {
      const linkedEnvMeta: Record<string, unknown> | null = form.addDataverse
        ? {
            ...(form.domainName.trim() ? { domainName: form.domainName.trim() } : {}),
            currency: { code: form.currencyCode },
            baseLanguage: parseInt(form.languageLcid, 10),
          }
        : form.domainName.trim()
        ? { domainName: form.domainName.trim() }
        : null

      const body: Record<string, unknown> = {
        location: form.location,
        properties: {
          displayName: form.displayName.trim(),
          environmentSku: form.environmentSku,
          ...(form.description.trim() ? { description: form.description.trim() } : {}),
          ...(form.securityGroupId.trim() ? { securityGroupId: form.securityGroupId.trim() } : {}),
          ...(linkedEnvMeta ? { linkedEnvironmentMetadata: linkedEnvMeta } : {}),
        },
      }

      const res = await fetch('/api/power-platform/environments', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (res.status === 202 || res.status === 201 || res.status === 200) {
        onCreated()
        handleClose()
        return
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || data?.details || `Request failed with status ${res.status}`)
      }

      onCreated()
      handleClose()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="bg-(--portal-standard-panel) rounded-lg shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col"
        onEscapeKeyDown={(event) => { if (submitting) event.preventDefault() }}
        onInteractOutside={(event) => { if (submitting) event.preventDefault() }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-(--portal-standard-border)">
          <div>
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">
            Create New Environment
          </DialogTitle>
          <DialogDescription>
            Configure the Power Platform environment to create.
          </DialogDescription>
          </div>
          <button
            onClick={handleClose}
            disabled={submitting}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) disabled:opacity-50"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-4 space-y-4 relative">
          {/* Submitting overlay */}
          {submitting && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-white/80 dark:bg-(--portal-standard-panel)/80 rounded-b-lg">
              <svg className="animate-spin h-8 w-8 text-(--portal-standard-info-text)" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              <p className="text-sm font-medium text-(--portal-standard-text)">
                Creating environment{form.addDataverse ? ' with Dataverse…' : '…'}
              </p>
              <p className="text-xs text-(--portal-standard-muted)">This may take a moment.</p>
            </div>
          )}

          {/* Error banner — top of form */}
          {error && (
            <div className="rounded-md bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 px-4 py-3 text-sm text-(--portal-standard-danger-text)">
              {error}
            </div>
          )}
          {/* Display Name */}
          <div>
            <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
              Display Name <span className="text-(--portal-standard-danger-text)">*</span>
            </label>
            <input
              aria-label="Display Name"
              type="text"
              value={form.displayName}
              onChange={e => setField('displayName', e.target.value)}
              placeholder="e.g. My Production Environment"
              maxLength={255}
              required
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            />
          </div>

          {/* Location */}
          <div>
            <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
              Region <span className="text-(--portal-standard-danger-text)">*</span>
            </label>
            <select
              aria-label="Region"
              value={form.location}
              onChange={e => setField('location', e.target.value)}
              required
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              {LOCATIONS.map(loc => (
                <option key={loc.value} value={loc.value}>{loc.label}</option>
              ))}
            </select>
          </div>

          {/* Environment Type */}
          <div>
            <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
              Environment Type <span className="text-(--portal-standard-danger-text)">*</span>
            </label>
            <select
              aria-label="Environment Type"
              value={form.environmentSku}
              onChange={e => setField('environmentSku', e.target.value)}
              required
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              {ENVIRONMENT_SKUS.map(sku => (
                <option key={sku.value} value={sku.value}>{sku.label}</option>
              ))}
            </select>
          </div>

          {/* Description */}
          <div>
            <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
              Description
            </label>
            <textarea
              aria-label="Description"
              value={form.description}
              onChange={e => setField('description', e.target.value)}
              placeholder="Optional description"
              rows={2}
              maxLength={2000}
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) resize-none"
            />
          </div>

          {/* Dataverse toggle */}
          <div className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-surface) px-4 py-3">
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                aria-label="Add Dataverse database"
                type="checkbox"
                checked={Boolean(form.addDataverse)}
                onChange={e => setField('addDataverse', e.target.checked)}
                className="h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus)"
              />
              <span className="text-sm font-medium text-(--portal-standard-text)">
                Add a Dataverse database
              </span>
            </label>
            <p className="mt-1 ml-7 text-xs text-(--portal-standard-muted)">
              Required for model-driven apps, Copilot Studio agents, and most Power Platform features.
            </p>
          </div>

          {/* Dataverse settings — shown when addDataverse is checked */}
          {form.addDataverse && (
            <>
              {/* Currency */}
              <div>
                <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                  Currency <span className="text-(--portal-standard-danger-text)">*</span>
                </label>
                <select
                  aria-label="Currency"
                  value={form.currencyCode}
                  onChange={e => setField('currencyCode', e.target.value)}
                  required
                  className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                >
                  {CURRENCIES.map(c => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>

              {/* Language */}
              <div>
                <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                  Language <span className="text-(--portal-standard-danger-text)">*</span>
                </label>
                <select
                  aria-label="Language"
                  value={form.languageLcid}
                  onChange={e => setField('languageLcid', e.target.value)}
                  required
                  className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                >
                  {LANGUAGES.map(l => (
                    <option key={l.value} value={l.value}>{l.label}</option>
                  ))}
                </select>
              </div>

              {/* Domain Name */}
              <div>
                <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                  Domain Name
                  <span className="ml-1 text-xs text-(--portal-standard-muted)">(optional — Dataverse URL prefix, must be unique)</span>
                </label>
                <input
                  aria-label="Enable Dynamics 365 apps"
                  type="text"
                  value={form.domainName}
                  onChange={e => setField('domainName', e.target.value.replace(/[^a-zA-Z0-9-]/g, ''))}
                  placeholder="e.g. myprod"
                  maxLength={63}
                  className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                />
              </div>
            </>
          )}

          {/* Security Group */}
          <div>
            <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
              Security Group
              <span className="ml-1 text-xs text-(--portal-standard-muted)">(optional — restrict access to an Entra ID security group)</span>
            </label>
            <SecurityGroupPicker
              value={form.securityGroupId}
              onChange={(id) => setField('securityGroupId', id)}
            />
          </div>


        </form>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-(--portal-standard-border)">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-(--portal-standard-text) bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded-md hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="create-env-form"
            onClick={handleSubmit}
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-white bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) rounded-md disabled:opacity-50 flex items-center gap-2"
          >
            {submitting && (
              <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
            )}
            {submitting ? 'Creating...' : 'Create Environment'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
