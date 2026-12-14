'use client'

import { useApiData } from '@/lib/apiClient'
import { CurrencyDollarIcon, PlusIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useMemo, useState } from 'react'
import PageHeader from '@/app/components/PageHeader'
import { formatAbsoluteDateTime } from '@/lib/time'
import CreateBillingPolicyModal from './CreateBillingPolicyModal'

interface BillingPolicy {
  id: string
  name: string
  status: string
  currency?: string
  billingInstrument?: {
    id: string
  }
  billingPeriod?: string
  environment?: {
    id: string
    name: string
  }
  subscription?: {
    id: string
    name: string
  }
  location?: string
  createdDateTime?: string
  modifiedDateTime?: string
}

interface BillingPoliciesResponse {
  value: BillingPolicy[]
  /** True when the list reached its page limit, so more plans exist than are shown. */
  truncated?: boolean
}

export default function BillingPoliciesPage() {
  const [searchTerm, setSearchTerm] = useState('')
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [createdName, setCreatedName] = useState<string | null>(null)
  
  // Use SWR for data fetching with automatic caching
  const { data, error: fetchError, isLoading, isValidating, mutate } = useApiData<BillingPoliciesResponse>(
    '/api/power-platform/licensing/billing-policies',
    {
      dedupingInterval: 60000, // Cache for 60 seconds
    }
  )

  const policies = useMemo(
    () => [...(data?.value ?? [])].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    [data]
  )
  const error = fetchError ? (fetchError.message || 'Failed to fetch billing plans') : null

  // Filter policies based on search
  const filteredPolicies = policies.filter(policy => {
    if (!searchTerm) return true
    const search = searchTerm.toLowerCase()
    return (
      policy.name?.toLowerCase().includes(search) ||
      policy.status?.toLowerCase().includes(search) ||
      policy.environment?.name?.toLowerCase().includes(search) ||
      policy.subscription?.name?.toLowerCase().includes(search)
    )
  })

  return (
    <div className="p-4 sm:p-6 min-w-0 flex-1 min-h-0 flex flex-col space-y-4">
      <PageHeader
        eyebrow="Power Platform"
        title="Billing Plans"
        description="View billing plans for Power Platform environments. Billing plans define how environments are billed and which Azure subscription they're associated with."
        icon={CurrencyDollarIcon}
        accent="teal"
        onRefresh={() => mutate()}
        refreshing={isLoading || isValidating}
      />

      {/* Search first, actions right */}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input
          aria-label="Search billing plans"
          type="search"
          placeholder="Search plans…"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="portal-input min-h-10 w-full max-w-xs rounded-lg px-3 py-1.5 text-sm"
        />
        <span role="status" className="portal-standard-muted">
          {data ? `Showing ${filteredPolicies.length} of ${policies.length} plans` : ''}
        </span>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => { setCreatedName(null); setIsCreateOpen(true) }}
            className="portal-btn portal-btn-primary inline-flex items-center gap-1.5"
          >
            <PlusIcon className="h-4 w-4" aria-hidden="true" />
            Add billing plan
          </button>
        </div>
      </div>

      <div role="status" aria-live="polite">
        {data?.truncated && (
          <p className="portal-card rounded-md px-4 py-2 text-sm">
            Only the first {policies.length} billing plans are shown. Open the Power Platform admin center to see the rest.
          </p>
        )}
        {createdName && (
          <p className="rounded-md border border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-text)/10 px-4 py-2 text-sm text-(--portal-standard-success-text)">
            Billing plan &ldquo;{createdName}&rdquo; was created. Link environments to it to start billing their usage to the Azure subscription.
          </p>
        )}
      </div>

      <CreateBillingPolicyModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onCreated={(policyName) => {
          setIsCreateOpen(false)
          setCreatedName(policyName)
          void mutate()
        }}
      />

      <div className="flex-1 min-h-0 overflow-y-auto">
        {isLoading ? (
          <div role="status" className="flex justify-center items-center py-8 portal-standard-muted">
            <svg aria-hidden="true" className="animate-spin motion-reduce:animate-none h-6 w-6 mr-2 text-(--portal-standard-accent)" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
            </svg>
            Loading billing plans…
          </div>
        ) : error && !data ? (
          <div role="alert" className="portal-card rounded-2xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-4 sm:p-6 mb-6">
            <p className="text-(--portal-standard-danger-text) font-medium">{error}</p>
            <p className="text-sm portal-standard-muted mt-2">
              This feature requires appropriate permissions to access the Power Platform Licensing API.
            </p>
            <div className="mt-4 p-4 portal-card rounded-lg border border-(--portal-standard-border)">
              <h3 className="text-sm font-semibold mb-2 text-(--portal-standard-text)">Troubleshooting</h3>
              <ul className="list-disc pl-5 text-sm space-y-1 text-(--portal-standard-text)">
                <li>Ensure you have admin access to Power Platform</li>
                <li>Verify billing plans exist for your tenant</li>
                <li>Check that the app has the required API permissions</li>
              </ul>
            </div>
            <button type="button" onClick={() => void mutate()} className="portal-btn portal-btn-secondary mt-4">
              Try again
            </button>
          </div>
        ) : filteredPolicies.length === 0 ? (
          <div className="text-center py-12">
            <CurrencyDollarIcon aria-hidden="true" className="h-12 w-12 portal-standard-muted mx-auto mb-4" />
            <p className="text-(--portal-standard-muted)">
              {searchTerm ? 'No billing plans match your search' : 'No billing plans found'}
            </p>
            {searchTerm ? (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="mt-2 text-(--portal-standard-accent) hover:underline text-sm"
              >
                Clear search
              </button>
            ) : (
              <p className="mt-1 text-sm text-(--portal-standard-muted)">Use Add billing plan to create one.</p>
            )}
          </div>
        ) : (
          <>
          {error && (
            <p role="alert" className="mb-3 rounded-md border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-text)/10 px-4 py-2 text-sm text-(--portal-standard-warning-text)">
              The latest refresh failed: {error}. Showing the last loaded plans.
            </p>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredPolicies.map((policy) => (
              <div
                key={policy.id}
                className="portal-card rounded-2xl border border-(--portal-standard-border) p-4"
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-semibold text-(--portal-standard-text) truncate">
                      {policy.name || 'Unnamed plan'}
                    </h3>
                  </div>
                  <span className={`portal-standard-status flex-shrink-0 ml-2 ${
                    policy.status === 'Enabled' || policy.status === 'Active'
                      ? 'portal-standard-status-success'
                      : policy.status === 'Disabled'
                      ? 'portal-standard-status-info'
                      : 'portal-standard-status-warning'
                  }`}>
                    Status: {policy.status || 'Unknown'}
                  </span>
                </div>

                <div className="space-y-2 text-sm">
                  {/* Subscription ID - extracted from billingInstrument */}
                  {policy.billingInstrument && typeof policy.billingInstrument === 'object' && policy.billingInstrument.id && (
                    <div>
                      <span className="text-(--portal-standard-muted)">Subscription ID: </span>
                      <span className="text-(--portal-standard-text) font-mono text-xs">
                        {(() => {
                          const match = policy.billingInstrument.id.match(/\/subscriptions\/([^/]+)/)
                          return match ? match[1] : 'N/A'
                        })()}
                      </span>
                    </div>
                  )}

                  {/* Resource Group - extracted from billingInstrument */}
                  {policy.billingInstrument && typeof policy.billingInstrument === 'object' && policy.billingInstrument.id && (
                    <div>
                      <span className="text-(--portal-standard-muted)">Resource group: </span>
                      <span className="text-(--portal-standard-text)">
                        {(() => {
                          const match = policy.billingInstrument.id.match(/\/resourceGroups\/([^/]+)/)
                          return match ? match[1] : 'N/A'
                        })()}
                      </span>
                    </div>
                  )}

                  {policy.environment && (
                    <div>
                      <span className="text-(--portal-standard-muted)">Environment: </span>
                      <Link
                        href={`/power-platform/environments?id=${encodeURIComponent(typeof policy.environment === 'object' ? policy.environment.id : String(policy.environment))}`}
                        className="text-(--portal-standard-accent) hover:underline"
                      >
                        {typeof policy.environment === 'object' ? (policy.environment.name || policy.environment.id) : String(policy.environment)}
                      </Link>
                    </div>
                  )}

                  {policy.currency && (
                    <div>
                      <span className="text-(--portal-standard-muted)">Currency: </span>
                      <span className="text-(--portal-standard-text)">{typeof policy.currency === 'object' ? JSON.stringify(policy.currency) : String(policy.currency)}</span>
                    </div>
                  )}

                  {policy.location && (
                    <div>
                      <span className="text-(--portal-standard-muted)">Location: </span>
                      <span className="text-(--portal-standard-text)">{typeof policy.location === 'object' ? JSON.stringify(policy.location) : String(policy.location)}</span>
                    </div>
                  )}

                  {policy.createdDateTime && (
                    <div className="text-xs text-(--portal-standard-muted) mt-3 pt-3 border-t border-(--portal-standard-border)">
                      Created: {formatAbsoluteDateTime(policy.createdDateTime)}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          </>
        )}
      </div>
    </div>
  )
}
