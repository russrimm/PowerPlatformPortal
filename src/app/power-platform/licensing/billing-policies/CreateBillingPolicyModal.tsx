'use client'

import { useEffect, useId, useState } from 'react'
import { useApiData } from '@/lib/apiClient'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

const LOCATIONS: Array<{ value: string; label: string }> = [
  { value: 'unitedstates', label: 'United States' },
  { value: 'canada', label: 'Canada' },
  { value: 'southamerica', label: 'South America' },
  { value: 'brazil', label: 'Brazil' },
  { value: 'europe', label: 'Europe' },
  { value: 'unitedkingdom', label: 'United Kingdom' },
  { value: 'france', label: 'France' },
  { value: 'germany', label: 'Germany' },
  { value: 'switzerland', label: 'Switzerland' },
  { value: 'norway', label: 'Norway' },
  { value: 'asia', label: 'Asia' },
  { value: 'australia', label: 'Australia' },
  { value: 'india', label: 'India' },
  { value: 'japan', label: 'Japan' },
  { value: 'korea', label: 'Korea' },
  { value: 'uae', label: 'UAE' },
  { value: 'southafrica', label: 'South Africa' },
]

const GUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const RESOURCE_GROUP_PATTERN = /^[\w.()-]{1,90}$/

interface AzureSubscription {
  subscriptionId: string
  displayName?: string
  state?: string
}

interface AzureSubscriptionsResponse {
  value?: AzureSubscription[]
}

interface FormValues {
  name: string
  location: string
  status: 'Enabled' | 'Disabled'
  subscriptionId: string
  resourceGroup: string
}

const DEFAULT_FORM: FormValues = {
  name: '',
  location: 'unitedstates',
  status: 'Enabled',
  subscriptionId: '',
  resourceGroup: '',
}

const inputClass = 'portal-input w-full rounded-md px-3 py-2 text-sm'

function upstreamMessage(details: unknown): string | null {
  if (typeof details === 'string') return details.trim().slice(0, 500) || null
  if (!details || typeof details !== 'object') return null
  const record = details as { message?: unknown; error?: unknown }
  if (typeof record.message === 'string') return record.message.slice(0, 500)
  if (typeof record.error === 'string') return record.error.slice(0, 500)
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as { message?: unknown }).message
    if (typeof nested === 'string') return nested.slice(0, 500)
  }
  return null
}

interface CreateBillingPolicyModalProps {
  isOpen: boolean
  onClose: () => void
  onCreated: (policyName: string) => void
}

export default function CreateBillingPolicyModal({ isOpen, onClose, onCreated }: CreateBillingPolicyModalProps) {
  const [form, setForm] = useState<FormValues>(DEFAULT_FORM)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const idPrefix = useId()

  const { data: subscriptionData, error: subscriptionError, isLoading: subscriptionsLoading } =
    useApiData<AzureSubscriptionsResponse>(isOpen ? '/api/azure/subscriptions' : null, {
      dedupingInterval: 60000,
    })

  const subscriptions = (subscriptionData?.value ?? [])
    .filter((subscription) => typeof subscription?.subscriptionId === 'string')
    .sort((a, b) => (a.displayName ?? a.subscriptionId).localeCompare(b.displayName ?? b.subscriptionId))
  const useSubscriptionPicker = !subscriptionsLoading && !subscriptionError && subscriptions.length > 0

  useEffect(() => {
    if (!isOpen) {
      setForm(DEFAULT_FORM)
      setError(null)
      setSubmitting(false)
    }
  }, [isOpen])

  function setField<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function handleClose() {
    if (submitting) return
    onClose()
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (submitting) return
    setError(null)

    const name = form.name.trim()
    const subscriptionId = form.subscriptionId.trim()
    const resourceGroup = form.resourceGroup.trim()

    if (!name) return setError('Enter a name for the billing plan.')
    if (!GUID_PATTERN.test(subscriptionId)) return setError('Select an Azure subscription, or enter a valid subscription ID.')
    if (!RESOURCE_GROUP_PATTERN.test(resourceGroup) || resourceGroup.endsWith('.')) {
      return setError('Enter a valid resource group name (letters, numbers, underscores, periods, hyphens and parentheses; up to 90 characters).')
    }

    setSubmitting(true)
    try {
      const response = await fetch('/api/power-platform/licensing/billing-policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          location: form.location,
          status: form.status,
          billingInstrument: { subscriptionId, resourceGroup },
        }),
      })

      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: unknown; details?: unknown }
        const detail = upstreamMessage(body.details)
        const base = typeof body.error === 'string' ? body.error : `Request failed with status ${response.status}`
        setError(detail ? `${base}. ${detail}` : base)
        return
      }

      onCreated(name)
    } catch {
      setError('The billing plan request did not complete. Check the billing plan list before retrying to avoid creating a duplicate.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        onEscapeKeyDown={(event) => { if (submitting) event.preventDefault() }}
        onInteractOutside={(event) => { if (submitting) event.preventDefault() }}
      >
        <DialogHeader>
          <DialogTitle>Add billing plan</DialogTitle>
          <DialogDescription>
            Create a pay-as-you-go billing plan that bills Power Platform usage to an Azure subscription and resource group.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
          <DialogBody className="space-y-4">
            {error && (
              <div role="alert" className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/10 px-4 py-3 text-sm text-(--portal-standard-danger-text)">
                {error}
              </div>
            )}

            <div>
              <label htmlFor={`${idPrefix}-name`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Name <span aria-hidden="true" className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id={`${idPrefix}-name`}
                type="text"
                value={form.name}
                onChange={(e) => setField('name', e.target.value)}
                maxLength={100}
                required
                aria-required="true"
                placeholder="e.g. Contoso pay-as-you-go"
                className={inputClass}
              />
            </div>

            <div>
              <label htmlFor={`${idPrefix}-location`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Region <span aria-hidden="true" className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <select
                id={`${idPrefix}-location`}
                value={form.location}
                onChange={(e) => setField('location', e.target.value)}
                className={inputClass}
              >
                {LOCATIONS.map((location) => (
                  <option key={location.value} value={location.value}>{location.label}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-(--portal-standard-muted)">
                Only environments in this region can use the plan.
              </p>
            </div>

            <div>
              <label htmlFor={`${idPrefix}-subscription`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Azure subscription <span aria-hidden="true" className="text-(--portal-standard-danger-text)">*</span>
              </label>
              {useSubscriptionPicker ? (
                <select
                  id={`${idPrefix}-subscription`}
                  value={form.subscriptionId}
                  onChange={(e) => setField('subscriptionId', e.target.value)}
                  required
                  aria-required="true"
                  className={inputClass}
                >
                  <option value="">Select a subscription</option>
                  {subscriptions.map((subscription) => (
                    <option key={subscription.subscriptionId} value={subscription.subscriptionId}>
                      {subscription.displayName
                        ? `${subscription.displayName} (${subscription.subscriptionId})`
                        : subscription.subscriptionId}
                      {subscription.state && subscription.state !== 'Enabled' ? ` – ${subscription.state}` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    id={`${idPrefix}-subscription`}
                    type="text"
                    value={form.subscriptionId}
                    onChange={(e) => setField('subscriptionId', e.target.value)}
                    disabled={subscriptionsLoading}
                    required
                    aria-required="true"
                    aria-describedby={`${idPrefix}-subscription-hint`}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    className={`${inputClass} font-mono`}
                  />
                  <p id={`${idPrefix}-subscription-hint`} className="mt-1 text-xs text-(--portal-standard-muted)">
                    {subscriptionsLoading
                      ? 'Loading your Azure subscriptions…'
                      : 'Your Azure subscriptions could not be listed. Enter the subscription ID.'}
                  </p>
                </>
              )}
            </div>

            <div>
              <label htmlFor={`${idPrefix}-resource-group`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Resource group <span aria-hidden="true" className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id={`${idPrefix}-resource-group`}
                type="text"
                value={form.resourceGroup}
                onChange={(e) => setField('resourceGroup', e.target.value)}
                maxLength={90}
                required
                aria-required="true"
                aria-describedby={`${idPrefix}-resource-group-hint`}
                placeholder="e.g. rg-power-platform-billing"
                className={inputClass}
              />
              <p id={`${idPrefix}-resource-group-hint`} className="mt-1 text-xs text-(--portal-standard-muted)">
                The resource group must exist in the subscription, and you need permission to create resources in it.
              </p>
            </div>

            <div>
              <label htmlFor={`${idPrefix}-status`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Status
              </label>
              <select
                id={`${idPrefix}-status`}
                value={form.status}
                onChange={(e) => setField('status', e.target.value === 'Disabled' ? 'Disabled' : 'Enabled')}
                className={inputClass}
              >
                <option value="Enabled">Enabled</option>
                <option value="Disabled">Disabled</option>
              </select>
            </div>
          </DialogBody>

          <DialogFooter>
            <button
              type="button"
              onClick={handleClose}
              disabled={submitting}
              className="portal-btn portal-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              aria-busy={submitting}
              className="portal-btn portal-btn-primary"
            >
              {submitting ? 'Creating…' : 'Create billing plan'}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
