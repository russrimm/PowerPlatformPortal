'use client'

// Page: /power-platform/environments/request
//
// A self-service form that captures everything the Logic App needs to
// provision a Power Platform environment on the requester's behalf. We do
// NOT call the Power Platform provisioning API directly from this app — the Logic App
// owns those privileges.

import { cloneElement, useEffect, useMemo, useRef, useState, type AriaAttributes, type ReactElement } from 'react'
import Link from 'next/link'
import {
  CheckCircleIcon,
  ExclamationTriangleIcon,
  CloudArrowUpIcon,
  ArrowLeftIcon,
} from '@heroicons/react/24/outline'
import EntraUserPicker, { type EntraUser } from '@/app/microsoft365/activity/EntraUserPicker'
import PageHeader from '@/app/components/PageHeader'
import { PAYG_ENVIRONMENT_TYPES } from '@/lib/schemas/environment-request'
import { classifyAuthFailure } from '@/lib/clientAuthRecovery'
import {
  billingPolicyIneligibility,
  parseBillingPolicy,
  type BillingPolicyIneligibility,
  type BillingPolicySummary,
} from '@/lib/power-platform/environmentBillingPolicy'

const LOCATIONS: Array<{ value: string; label: string }> = [
  { value: 'unitedstates', label: 'United States' },
  { value: 'unitedstates2', label: 'United States 2' },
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

const ENVIRONMENT_TYPES = ['Production', 'Sandbox', 'Trial', 'Developer'] as const

const CADENCES = ['Frequent', 'Moderate'] as const

const RELEASE_CYCLES: Array<{ value: 'Early' | 'GA'; label: string }> = [
  { value: 'GA', label: 'General Availability (recommended)' },
  { value: 'Early', label: 'Early release channel' },
]

const CURRENCIES: Array<{ value: string; label: string }> = [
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

const LANGUAGES: Array<{ value: string; label: string }> = [
  { value: '1033', label: 'English (United States)' },
  { value: '2057', label: 'English (United Kingdom)' },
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
  { value: '1025', label: 'Arabic' },
]

const COMMON_TEMPLATES: Array<{ value: string; label: string }> = [
  { value: 'D365_CDSSampleApp', label: 'Sample apps and data' },
  { value: 'D365_Sales', label: 'Dynamics 365 Sales' },
  { value: 'D365_CustomerService', label: 'Dynamics 365 Customer Service' },
  { value: 'D365_FieldService', label: 'Dynamics 365 Field Service' },
  { value: 'D365_ProjectServiceAutomation', label: 'Dynamics 365 Project Service' },
  { value: 'D365_Marketing', label: 'Dynamics 365 Marketing' },
]

interface RequesterState {
  businessJustification: string
}

interface DataverseState {
  languageCode: string
  currencyCode: string
  domain: string
  templates: string[]
}

interface FormState {
  displayName: string
  description: string
  environmentType: (typeof ENVIRONMENT_TYPES)[number]
  location: string
  azureRegion: string
  cadence: (typeof CADENCES)[number] | ''
  ownerId: string
  billingPolicyId: string
  releaseCycle: 'Early' | 'GA' | ''
  allowBingSearch: boolean
  allowMovingDataAcrossRegions: boolean
  provisionDataverse: boolean
  dataverse: DataverseState
  requester: RequesterState
}

const INITIAL_STATE: FormState = {
  displayName: '',
  description: '',
  environmentType: 'Sandbox',
  location: 'unitedstates',
  azureRegion: '',
  cadence: '',
  ownerId: '',
  billingPolicyId: '',
  releaseCycle: '',
  allowBingSearch: false,
  allowMovingDataAcrossRegions: false,
  provisionDataverse: true,
  dataverse: {
    languageCode: '1033',
    currencyCode: 'USD',
    domain: '',
    templates: [],
  },
  requester: {
    businessJustification: '',
  },
}

type SubmissionState =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'success'; correlationId: string; message: string }
  // The Logic App received the request but did not confirm the outcome, so the
  // form must not invite a resubmission that would start a second approval.
  | { kind: 'unconfirmed'; correlationId: string; message: string }
  | {
      kind: 'error'
      message: string
      issues?: Record<string, string[]>
      correlationId?: string
      upstreamStatus?: number
      detailsText?: string
      // True when the failure originated upstream of our route (Logic App
      // workflow / Power Platform) rather than from the user's form input. Drives a
      // friendlier message so the user doesn't try to "fix" their form.
      isUpstream?: boolean
    }

function fieldError(issues: Record<string, string[]> | undefined, path: string): string | null {
  if (!issues) return null
  const list = issues[path]
  return list && list.length > 0 ? list[0] : null
}

const FIELD_LABELS: Record<string, string> = {
  displayName: 'Display name',
  environmentType: 'Environment type',
  location: 'Location',
  description: 'Description',
  cadence: 'Cadence',
  releaseCycle: 'Release cycle',
  azureRegion: 'Azure region',
  ownerId: 'Environment owner',
  billingPolicyId: 'Billing policy',
  dataverse: 'Dataverse database',
  'dataverse.currencyCode': 'Currency',
  'dataverse.languageCode': 'Base language',
  'dataverse.domain': 'URL domain name',
  'requester.businessJustification': 'Business justification',
  requester: 'Requester',
}

function fieldId(name: string) {
  return `environment-request-${name.replaceAll('.', '-')}`
}

type BillingPolicyState =
  | { kind: 'loading' }
  | { kind: 'error'; reason: 'reauth' | 'unavailable' }
  | { kind: 'loaded'; policies: BillingPolicySummary[]; truncated: boolean }

// What an empty billing selection resolves to on the server: the configured
// tenant default policy, or none (prepaid tenant capacity).
type TenantDefaultState =
  | { kind: 'loading' }
  | { kind: 'unknown' }
  | { kind: 'loaded'; policyId: string | null }

const TENANT_DEFAULT_INELIGIBILITY: Record<BillingPolicyIneligibility, string> = {
  disabled: 'is not enabled',
  location_mismatch: 'is for a different location',
  no_dataverse_payg: 'does not bill Dataverse storage as pay-as-you-go',
}

const PREPAID_CAPACITY_WARNING =
  'No billing policy is selected, so this environment will use your tenant\u2019s prepaid capacity. Power Platform rejects the request when less than 1 GB of Dataverse database capacity is free. Select a pay-as-you-go billing policy to bill the environment, including Dataverse storage, to Azure.'

class BillingPolicyReauthError extends Error {}

function supportsPayg(environmentType: FormState['environmentType']) {
  return PAYG_ENVIRONMENT_TYPES.has(environmentType)
}

function billingPolicyLabel(policy: BillingPolicySummary) {
  const scope = [policy.subscriptionId && `subscription ${policy.subscriptionId}`, policy.resourceGroup]
    .filter(Boolean)
    .join(', ')
  return scope ? `${policy.name} (${scope})` : policy.name
}

export default function RequestEnvironmentPage() {
  const [form, setForm] = useState<FormState>(INITIAL_STATE)
  const [submission, setSubmission] = useState<SubmissionState>({ kind: 'idle' })
  const [selectedOwner, setSelectedOwner] = useState<EntraUser | null>(null)
  const errorSummary = useRef<HTMLDivElement>(null)
  const issues = submission.kind === 'error' ? submission.issues : undefined

  useEffect(() => {
    if (submission.kind === 'error') errorSummary.current?.focus()
  }, [submission.kind])

  const isDeveloperType = form.environmentType === 'Developer'
  const needsDataverse = form.provisionDataverse
  const billingAvailable = supportsPayg(form.environmentType)

  const [billingPolicies, setBillingPolicies] = useState<BillingPolicyState>({ kind: 'loading' })
  const [billingPolicyLoad, setBillingPolicyLoad] = useState(0)
  const [tenantDefault, setTenantDefault] = useState<TenantDefaultState>({ kind: 'loading' })
  // Once the requester picks a billing option, including "none", it is never
  // replaced by an automatic selection.
  const [billingPolicyChosen, setBillingPolicyChosen] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/power-platform/environments/request', {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Request defaults returned ${res.status}`)
        const data = (await res.json()) as { tenantDefaultBillingPolicyId?: unknown }
        const policyId = data?.tenantDefaultBillingPolicyId
        if (policyId !== null && typeof policyId !== 'string') throw new Error('Unexpected request defaults')
        setTenantDefault({ kind: 'loaded', policyId })
      })
      .catch(() => {
        if (!controller.signal.aborted) setTenantDefault({ kind: 'unknown' })
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/power-platform/licensing/billing-policies', {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.status === 401) throw new BillingPolicyReauthError()
        if (!res.ok) throw new Error(`Billing policies returned ${res.status}`)
        const data = (await res.json()) as { value?: unknown; nextLink?: unknown; '@odata.nextLink'?: unknown }
        const values = Array.isArray(data?.value) ? data.value : []
        const policies = values
          .map(parseBillingPolicy)
          .filter((policy): policy is BillingPolicySummary => policy !== null)
        setBillingPolicies({
          kind: 'loaded',
          policies,
          truncated: Boolean(data?.nextLink || data?.['@odata.nextLink']),
        })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setBillingPolicies({ kind: 'error', reason: err instanceof BillingPolicyReauthError ? 'reauth' : 'unavailable' })
      })
    return () => controller.abort()
  }, [billingPolicyLoad])

  function retryBillingPolicies() {
    setBillingPolicies({ kind: 'loading' })
    setBillingPolicyLoad((n) => n + 1)
  }

  const eligibleBillingPolicies = useMemo(
    () => billingPolicies.kind === 'loaded'
      ? billingPolicies.policies.filter((policy) => billingPolicyIneligibility(policy, form.location) === null)
      : [],
    [billingPolicies, form.location],
  )

  // Without a tenant default, an empty selection silently falls back to
  // prepaid capacity. When exactly one policy can bill this environment,
  // including its Dataverse storage, select it until the requester chooses.
  const automaticBillingPolicyId = billingAvailable && !billingPolicyChosen && !form.billingPolicyId
    && tenantDefault.kind === 'loaded' && tenantDefault.policyId === null
    && billingPolicies.kind === 'loaded' && !billingPolicies.truncated
    && eligibleBillingPolicies.length === 1
    ? eligibleBillingPolicies[0].id
    : ''
  const billingPolicyId = billingAvailable ? form.billingPolicyId || automaticBillingPolicyId : ''
  const billingOptionsLoading = billingAvailable
    && (tenantDefault.kind === 'loading' || billingPolicies.kind === 'loading')
  const submitDisabled = submission.kind === 'submitting' || billingOptionsLoading

  const tenantDefaultPolicy = tenantDefault.kind === 'loaded' && tenantDefault.policyId && billingPolicies.kind === 'loaded'
    ? billingPolicies.policies.find((policy) => policy.id.toLowerCase() === tenantDefault.policyId?.toLowerCase())
    : undefined
  const emptyBillingOptionLabel = tenantDefault.kind === 'loaded' && tenantDefault.policyId === null
    ? 'None \u2013 use prepaid tenant capacity'
    : tenantDefaultPolicy ? `Tenant default (${tenantDefaultPolicy.name})` : 'Tenant default'
  const emptyChoiceDescription = tenantDefault.kind === 'loaded' && tenantDefault.policyId === null
    ? 'without a billing policy, using prepaid tenant capacity'
    : 'with the tenant default'

  let billingWarning: string | null = null
  if (billingAvailable && !billingPolicyId) {
    if (tenantDefault.kind === 'loaded' && tenantDefault.policyId === null) {
      billingWarning = PREPAID_CAPACITY_WARNING
    } else if (tenantDefaultPolicy) {
      const reason = billingPolicyIneligibility(tenantDefaultPolicy, form.location)
      if (reason) {
        billingWarning = `The tenant default billing policy ${tenantDefaultPolicy.name} ${TENANT_DEFAULT_INELIGIBILITY[reason]}, so it may not cover this environment. Select a pay-as-you-go billing policy that bills Dataverse storage for this location.`
      }
    }
  }

  const payloadPreview = useMemo(() => {
    const { dataverse, provisionDataverse, ...rest } = form
    const body: Record<string, unknown> = { ...rest, provisionDataverse }
    if (provisionDataverse) body.dataverse = dataverse
    body.billingPolicyId = billingPolicyId
    // Strip empty optional fields for clarity in the preview.
    Object.keys(body).forEach((k) => {
      const v = body[k]
      if (v === '' || v === null) delete body[k]
    })
    return body
  }, [form, billingPolicyId])

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => {
      const next = { ...prev, [key]: value }
      // A pay-as-you-go policy only applies to Production and Sandbox
      // environments in its own location, so drop an incompatible selection.
      if ((key === 'environmentType' || key === 'location') && next.billingPolicyId) {
        const stillEligible = supportsPayg(next.environmentType) && billingPolicies.kind === 'loaded'
          && billingPolicies.policies.some((policy) =>
            policy.id === next.billingPolicyId && billingPolicyIneligibility(policy, next.location) === null)
        if (!stillEligible) next.billingPolicyId = ''
      }
      return next
    })
    clearFieldError(key)
    // Eligibility depends on type and location, so an earlier policy error no
    // longer describes the current selection.
    if (key === 'environmentType' || key === 'location') clearFieldError('billingPolicyId')
  }

  function updateDataverse<K extends keyof DataverseState>(key: K, value: DataverseState[K]) {
    setForm((prev) => ({ ...prev, dataverse: { ...prev.dataverse, [key]: value } }))
    clearFieldError(`dataverse.${key}`)
  }

  function updateRequester<K extends keyof RequesterState>(key: K, value: RequesterState[K]) {
    setForm((prev) => ({ ...prev, requester: { ...prev.requester, [key]: value } }))
    clearFieldError(`requester.${key}`)
  }

  function clearFieldError(name: string) {
    setSubmission(prev => {
      if (prev.kind !== 'error' || !prev.issues?.[name]) return prev
      const remaining = { ...prev.issues }
      delete remaining[name]
      return { ...prev, issues: remaining }
    })
  }

  function toggleTemplate(value: string) {
    setForm((prev) => {
      const has = prev.dataverse.templates.includes(value)
      const next = has
        ? prev.dataverse.templates.filter((t) => t !== value)
        : [...prev.dataverse.templates, value]
      return { ...prev, dataverse: { ...prev.dataverse, templates: next } }
    })
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (billingOptionsLoading) return
    setSubmission({ kind: 'submitting' })

    // Strip empty optional strings so they aren't sent to the Logic App.
    // Note: requester name/email and the environment-group/security-group
    // GUIDs are NOT sent from the client — the server injects them from the
    // authenticated Entra session and tenant defaults. A selected
    // pay-as-you-go billing policy is sent and verified server-side.
    const body: Record<string, unknown> = {
      displayName: form.displayName.trim(),
      environmentType: form.environmentType,
      location: form.location,
      provisionDataverse: form.provisionDataverse,
      allowBingSearch: form.allowBingSearch,
      allowMovingDataAcrossRegions: form.allowMovingDataAcrossRegions,
      requester: {
        businessJustification: form.requester.businessJustification.trim(),
      },
    }
    if (form.description.trim()) body.description = form.description.trim()
    if (form.azureRegion.trim()) body.azureRegion = form.azureRegion.trim()
    if (form.cadence) body.cadence = form.cadence
    if (form.releaseCycle) body.releaseCycle = form.releaseCycle
    if (isDeveloperType && form.ownerId.trim()) body.ownerId = form.ownerId.trim()
    if (billingPolicyId) body.billingPolicyId = billingPolicyId
    if (form.provisionDataverse) {
      const dv: Record<string, unknown> = {
        languageCode: form.dataverse.languageCode,
        currencyCode: form.dataverse.currencyCode.toUpperCase(),
      }
      if (form.dataverse.domain.trim()) dv.domain = form.dataverse.domain.trim()
      if (form.dataverse.templates.length) dv.templates = form.dataverse.templates
      body.dataverse = dv
    }

    try {
      const res = await fetch('/api/power-platform/environments/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      })
      const data = (await res.json().catch(() => null)) as
        | {
            status?: string | number
            message?: string
            correlationId?: string
            issues?: Record<string, string[]>
            error?: string
            details?: unknown
          }
        | null
      if (!res.ok) {
        if (data?.error === 'OutcomeUnknown') {
          setSubmission({
            kind: 'unconfirmed',
            correlationId: data.correlationId || '',
            message: data.message || 'The approval workflow did not confirm the outcome. Do not submit this request again.',
          })
          return
        }
        // The route may return a Logic-App error envelope:
        //   { error, message, correlationId, status, details }
        // where `details` is whatever JSON/text the Logic App returned. We
        // surface a compact version of that so the user/admin can see *why*
        // the Logic App rejected the request instead of just a generic
        // "rejected" message.
        let detailsText: string | undefined
        if (data?.details !== undefined && data?.details !== null) {
          try {
            detailsText =
              typeof data.details === 'string'
                ? data.details
                : JSON.stringify(data.details, null, 2)
          } catch {
            detailsText = String(data.details)
          }
          if (detailsText && detailsText.length > 2000) {
            detailsText = `${detailsText.slice(0, 2000)}…`
          }
        }
        // Detect upstream-origin errors so the UI can say "Power Platform
        // didn't respond, your input is fine" rather than implying the form
        // was rejected. UpstreamError = Logic App returned non-2xx;
        // UpstreamUnavailable = we couldn't reach the Logic App at all.
        const isUpstream =
          data?.error === 'UpstreamError' || data?.error === 'UpstreamUnavailable'
        const capacityRejected = isUpstream && Boolean(detailsText?.includes('InsufficientCapacity'))
        const authFailure = classifyAuthFailure(res.status, data, 'this request')
        const friendlyMessage = authFailure
          ? authFailure.kind === 'session'
            ? 'Your sign-in or Power Platform consent needs to be refreshed before this request can be verified. Sign in again, then resubmit.'
            : authFailure.message
          : capacityRejected
          ? 'Power Platform rejected the environment because your tenant doesn\u2019t have enough free Dataverse database capacity. Select a pay-as-you-go billing policy that bills Dataverse storage, or ask an administrator to free up capacity, then resubmit.'
          : isUpstream
          ? data?.error === 'UpstreamUnavailable'
            ? "We couldn\u2019t reach the provisioning Logic App, so the request wasn\u2019t sent. Your form input looks fine \u2014 please try again in a minute. If this keeps happening, share the tracking ID below with an administrator."
            : "Power Platform didn\u2019t complete the request. Your form input looks fine \u2014 the Logic App rejected it. If it keeps happening, share the tracking ID below with an administrator."
          : data?.message || `Request failed with status ${res.status}.`
        setSubmission({
          kind: 'error',
          message: friendlyMessage,
          issues: data?.issues,
          correlationId: data?.correlationId,
          upstreamStatus: typeof data?.status === 'number' ? data.status : undefined,
          detailsText,
          isUpstream,
        })
        return
      }
      setSubmission({
        kind: 'success',
        correlationId: data?.correlationId || '',
        message: data?.message || 'Request submitted.',
      })
    } catch {
      // The portal may have forwarded the request before the browser lost the
      // connection, so a resubmission could start a duplicate approval.
      setSubmission({
        kind: 'unconfirmed',
        correlationId: '',
        message: 'The connection was lost before the portal confirmed your request, so it may already have been sent for approval. Check the approval request or the environments list before submitting it again.',
      })
    }
  }

  if (submission.kind === 'success' || submission.kind === 'unconfirmed') {
    const confirmed = submission.kind === 'success'
    return (
      <div className="min-h-screen p-4 sm:p-6 lg:p-8">
        <div className="max-w-3xl mx-auto">
          <div className="portal-card p-8 text-center">
            {confirmed
              ? <CheckCircleIcon aria-hidden="true" className="mx-auto h-14 w-14 text-(--portal-standard-success-text)" />
              : <ExclamationTriangleIcon aria-hidden="true" className="mx-auto h-14 w-14 text-(--portal-standard-warning-text)" />}
            <h1 className="mt-4 text-2xl font-semibold text-(--portal-standard-text)">
              {confirmed ? 'Request submitted' : 'Request sent \u2013 outcome not confirmed'}
            </h1>
            <p className="mt-2 text-sm text-(--portal-standard-muted)">{submission.message}</p>
            {submission.correlationId && (
              <p className="mt-3 text-xs text-(--portal-standard-muted)">
                Tracking ID: <span className="font-mono">{submission.correlationId}</span>
              </p>
            )}
            <div className="mt-6 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setSubmission({ kind: 'idle' })
                  setForm(INITIAL_STATE)
                  setBillingPolicyChosen(false)
                }}
                className="px-4 py-2 rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-sm text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
              >
                {confirmed ? 'Submit another request' : 'Start a different request'}
              </button>
              <Link href="/power-platform/environments" className="portal-btn portal-btn-primary">
                Back to environments
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-4xl mx-auto">
        <div className="mb-6">
          <Link
            href="/power-platform/environments"
            className="mb-2 inline-flex items-center gap-1 text-sm text-(--portal-standard-info-text) hover:underline"
          >
            <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
            Back to environments
          </Link>
          <PageHeader
            eyebrow="Power Platform"
            title="Request a new Power Platform environment"
            description={<>Submit this form and the request will be routed to a Logic App that handles provisioning on your behalf. You&rsquo;ll receive a tracking ID once the request is queued.</>}
            icon={CloudArrowUpIcon}
            accent="blue"
            className="mb-0"
          />
        </div>

        {submission.kind === 'error' && (
          <div ref={errorSummary} tabIndex={-1} aria-labelledby="environment-request-error-heading" className="portal-card mb-4 p-4 border border-(--portal-standard-danger-text)/40">
            <div className="flex items-start gap-3">
              <ExclamationTriangleIcon className="h-5 w-5 text-(--portal-standard-danger-text) mt-0.5" />
              <div className="text-sm w-full">
                <h2 id="environment-request-error-heading" className="font-semibold text-(--portal-standard-danger-text)">
                  {submission.isUpstream
                    ? 'Power Platform didn\u2019t complete your request'
                    : 'We couldn\u2019t submit your request'}
                </h2>
                <p className="text-(--portal-standard-text) mt-1">{submission.message}</p>
                {issues && (
                  <ul className="mt-2 list-disc pl-5">
                    {Object.entries(issues).filter(([, messages]) => messages.length > 0).map(([name, messages]) => {
                      const hasControl = FIELD_LABELS[name] &&
                        (name !== 'ownerId' || isDeveloperType) &&
                        (name !== 'billingPolicyId' || billingAvailable) &&
                        (!name.startsWith('dataverse.') || needsDataverse)
                      return (
                        <li key={name}>
                          {hasControl ? (
                            <a href={`#${fieldId(name)}`} className="underline">
                              {FIELD_LABELS[name]}: {messages[0]}
                            </a>
                          ) : messages[0]}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {(submission.upstreamStatus || submission.correlationId) && (
                  <p className="text-xs text-(--portal-standard-muted) mt-2">
                    {submission.upstreamStatus && (
                      <>Logic App status: <span className="font-mono">{submission.upstreamStatus}</span></>
                    )}
                    {submission.upstreamStatus && submission.correlationId && ' · '}
                    {submission.correlationId && (
                      <>Tracking ID: <span className="font-mono">{submission.correlationId}</span></>
                    )}
                  </p>
                )}
                {submission.detailsText && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-text)">
                      Show Logic App response
                    </summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-(--portal-standard-surface) p-3 text-xs font-mono text-(--portal-standard-text) whitespace-pre-wrap break-all">
                      {submission.detailsText}
                    </pre>
                  </details>
                )}
              </div>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          <p className="text-sm">Fields marked with * are required.</p>
          {/* Basics */}
          <section className="portal-card p-6">
            <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white mb-1">Basics</h2>
            <p className="text-xs text-(--portal-standard-muted) mb-4">
              These properties are required by the Power Platform admin API.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field
                name="displayName"
                label="Display name"
                required
                error={fieldError(issues, 'displayName')}
              >
                <input
                  type="text"
                  value={form.displayName}
                  onChange={(e) => update('displayName', e.target.value)}
                  maxLength={60}
                  required
                  placeholder="e.g. Finance UAT"
                  className={inputClass}
                />
              </Field>

              <Field name="environmentType" label="Environment type" required error={fieldError(issues, 'environmentType')}>
                <select
                  value={form.environmentType}
                  onChange={(e) => update('environmentType', e.target.value as FormState['environmentType'])}
                  className={inputClass}
                >
                  {ENVIRONMENT_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </Field>

              <Field name="location" label="Location" required hint="The Power Platform region/data center." error={fieldError(issues, 'location')}>
                <select
                  value={form.location}
                  onChange={(e) => update('location', e.target.value)}
                  className={inputClass}
                >
                  {LOCATIONS.map((l) => (
                    <option key={l.value} value={l.value}>{l.label}</option>
                  ))}
                </select>
              </Field>

              <Field
                name="description"
                label="Description"
                hint="Optional. Visible to administrators."
                error={fieldError(issues, 'description')}
              >
                <textarea
                  value={form.description}
                  onChange={(e) => update('description', e.target.value)}
                  maxLength={2000}
                  rows={2}
                  className={inputClass}
                />
              </Field>
            </div>
          </section>

          {/* Billing */}
          <section aria-labelledby="environment-request-billing-heading" className="portal-card p-6">
            <h2 id="environment-request-billing-heading" className="text-lg font-semibold text-(--portal-standard-text) dark:text-white mb-1">
              Billing
            </h2>
            <p className="text-xs text-(--portal-standard-muted) mb-4">
              A pay-as-you-go billing policy bills the environment&rsquo;s usage, including Dataverse
              storage, to a linked Azure subscription. Without a policy, the environment uses your
              tenant&rsquo;s prepaid capacity, and Power Platform rejects the request when less than
              1 GB of Dataverse database capacity is free.
            </p>

            {billingAvailable ? (
              <div className="grid grid-cols-1 gap-3">
                <Field
                  name="billingPolicyId"
                  label="Pay-as-you-go billing policy"
                  hint="Usage above the environment's included amounts, including Dataverse storage, is charged to the policy's Azure subscription."
                  error={fieldError(issues, 'billingPolicyId')}
                >
                  <select
                    value={billingPolicyId}
                    onChange={(e) => {
                      setBillingPolicyChosen(true)
                      update('billingPolicyId', e.target.value)
                    }}
                    aria-describedby={billingWarning ? 'environment-request-billing-warning' : undefined}
                    className={inputClass}
                  >
                    <option value="">{emptyBillingOptionLabel}</option>
                    {eligibleBillingPolicies.map((policy) => (
                      <option key={policy.id} value={policy.id}>{billingPolicyLabel(policy)}</option>
                    ))}
                  </select>
                </Field>
                {billingWarning && (
                  <p
                    id="environment-request-billing-warning"
                    className="portal-standard-status-warning flex items-start gap-2 rounded-md p-3 text-xs"
                  >
                    <ExclamationTriangleIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                    <span><span className="font-semibold">Warning: </span>{billingWarning}</span>
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <p role="status" className="text-xs text-(--portal-standard-muted)">
                    {billingPolicies.kind === 'loading' && 'Loading billing policies…'}
                    {billingPolicies.kind === 'error' && billingPolicies.reason === 'reauth' &&
                      `Billing policies couldn\u2019t be loaded because your sign-in or Power Platform consent needs to be refreshed. Sign in again, or submit ${emptyChoiceDescription}.`}
                    {billingPolicies.kind === 'error' && billingPolicies.reason === 'unavailable' &&
                      `Billing policies couldn\u2019t be loaded. Viewing them requires a Power Platform administrator role, or the service may be temporarily unavailable. You can still submit ${emptyChoiceDescription}.`}
                    {billingPolicies.kind === 'loaded' && eligibleBillingPolicies.length === 0 && !billingPolicies.truncated &&
                      `No enabled pay-as-you-go billing policy with Dataverse billing is available for ${LOCATIONS.find((l) => l.value === form.location)?.label ?? form.location}.`}
                    {billingPolicies.kind === 'loaded' && eligibleBillingPolicies.length === 0 && billingPolicies.truncated &&
                      `No eligible pay-as-you-go billing policy with Dataverse billing is shown on the first page for ${LOCATIONS.find((l) => l.value === form.location)?.label ?? form.location}.`}
                    {billingPolicies.kind === 'loaded' && eligibleBillingPolicies.length > 0 && !billingPolicies.truncated &&
                      `${eligibleBillingPolicies.length} billing ${eligibleBillingPolicies.length === 1 ? 'policy is' : 'policies are'} available for this location.`}
                    {billingPolicies.kind === 'loaded' && eligibleBillingPolicies.length > 0 && billingPolicies.truncated &&
                      `${eligibleBillingPolicies.length} eligible billing ${eligibleBillingPolicies.length === 1 ? 'policy is' : 'policies are'} shown on the first page for this location.`}
                    {automaticBillingPolicyId &&
                      ' It is selected because no tenant default is configured.'}
                    {billingPolicies.kind === 'loaded' && billingPolicies.truncated &&
                      ' Only the first page of billing policies is shown; auto-selection is skipped because more policies may be available.'}
                  </p>
                  {billingPolicies.kind === 'error' && (
                    <button
                      type="button"
                      onClick={retryBillingPolicies}
                      className="px-3 py-1.5 rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-xs text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                    >
                      Retry loading billing policies
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-sm text-(--portal-standard-text)">
                Pay-as-you-go billing is available only for Production and Sandbox environments.
              </p>
            )}
          </section>

          {/* Advanced */}
          <section className="portal-card p-6">
            <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white mb-1">Advanced</h2>
            <p className="text-xs text-(--portal-standard-muted) mb-4">
              Optional. Leave blank if you&rsquo;re not sure &mdash; sensible defaults will be used.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field name="cadence" label="Cadence" hint="Update channel for first-party features." error={fieldError(issues, 'cadence')}>
                <select
                  value={form.cadence}
                  onChange={(e) => update('cadence', e.target.value as FormState['cadence'])}
                  className={inputClass}
                >
                  <option value="">(default)</option>
                  {CADENCES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </Field>

              <Field name="releaseCycle" label="Release cycle" error={fieldError(issues, 'releaseCycle')}>
                <select
                  value={form.releaseCycle}
                  onChange={(e) => update('releaseCycle', e.target.value as FormState['releaseCycle'])}
                  className={inputClass}
                >
                  <option value="">(default)</option>
                  {RELEASE_CYCLES.map((r) => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </Field>

              <Field name="azureRegion" label="Azure region" hint="Optional Azure region pin (e.g. eastus)." error={fieldError(issues, 'azureRegion')}>
                <input
                  type="text"
                  value={form.azureRegion}
                  onChange={(e) => update('azureRegion', e.target.value)}
                  placeholder="eastus"
                  className={inputClass}
                />
              </Field>

              {isDeveloperType && (
                <div>
                  <EntraUserPicker
                    id={fieldId('ownerId')}
                    label="Environment owner"
                    aria-describedby={`${fieldId('ownerId')}-hint${fieldError(issues, 'ownerId') ? ` ${fieldId('ownerId')}-error` : ''}`}
                    aria-invalid={fieldError(issues, 'ownerId') ? true : undefined}
                    placeholder="Search Entra ID by name or UPN (3+ characters)"
                    value={selectedOwner}
                    onChange={(owner) => {
                      setSelectedOwner(owner)
                      update('ownerId', owner?.id ?? '')
                    }}
                  />
                  {fieldError(issues, 'ownerId') && (
                    <p id={`${fieldId('ownerId')}-error`} className="mt-1 text-xs text-(--portal-standard-danger-text)">
                      {fieldError(issues, 'ownerId')}
                    </p>
                  )}
                  <p id={`${fieldId('ownerId')}-hint`} className="mt-1 text-xs text-(--portal-standard-muted)">
                    Required for Developer environments. Select an Entra ID user to use as the owner.
                  </p>
                </div>
              )}
            </div>

            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
              <Toggle
                label="Allow Bing search in Copilot"
                checked={form.allowBingSearch}
                onChange={(v) => update('allowBingSearch', v)}
              />
              <Toggle
                label="Allow moving data across regions"
                checked={form.allowMovingDataAcrossRegions}
                onChange={(v) => update('allowMovingDataAcrossRegions', v)}
              />
            </div>
          </section>

          {/* Dataverse */}
          <section id={fieldId('dataverse')} tabIndex={-1} aria-labelledby="environment-request-dataverse-heading" aria-describedby={issues?.dataverse ? `${fieldId('dataverse')}-error` : undefined} className="portal-card p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="environment-request-dataverse-heading" className="text-lg font-semibold text-(--portal-standard-text) dark:text-white mb-1">
                  Dataverse database
                </h2>
                <p className="text-xs text-(--portal-standard-muted)">
                  Enable to provision a Dataverse database with the environment. Required for
                  Dynamics 365 first-party apps.
                </p>
              </div>
              <Toggle
                label={needsDataverse ? 'Provision' : 'Skip'}
                checked={form.provisionDataverse}
                onChange={(v) => update('provisionDataverse', v)}
              />
            </div>

            {issues?.dataverse && (
              <p id={`${fieldId('dataverse')}-error`} className="mt-2 text-sm text-(--portal-standard-danger-text)">
                {issues.dataverse.join(' ')}
              </p>
            )}

            {needsDataverse && (
              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <Field name="dataverse.currencyCode" label="Currency" required error={fieldError(issues, 'dataverse.currencyCode')}>
                  <select
                    aria-describedby={issues?.dataverse ? `${fieldId('dataverse')}-error` : undefined}
                    value={form.dataverse.currencyCode}
                    onChange={(e) => updateDataverse('currencyCode', e.target.value)}
                    className={inputClass}
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </Field>

                <Field name="dataverse.languageCode" label="Base language" required error={fieldError(issues, 'dataverse.languageCode')}>
                  <select
                    aria-describedby={issues?.dataverse ? `${fieldId('dataverse')}-error` : undefined}
                    value={form.dataverse.languageCode}
                    onChange={(e) => updateDataverse('languageCode', e.target.value)}
                    className={inputClass}
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.value} value={l.value}>{l.label} ({l.value})</option>
                    ))}
                  </select>
                </Field>

                <Field
                  name="dataverse.domain"
                  label="URL domain name"
                  hint="Optional. The subdomain in https://<domain>.crm.dynamics.com."
                  error={fieldError(issues, 'dataverse.domain')}
                >
                  <input
                    aria-describedby={issues?.dataverse ? `${fieldId('dataverse')}-error` : undefined}
                    type="text"
                    value={form.dataverse.domain}
                    onChange={(e) => updateDataverse('domain', e.target.value)}
                    placeholder="finance-uat"
                    className={inputClass}
                  />
                </Field>

                <fieldset className="min-w-0 md:col-span-2">
                  <legend className="block text-xs font-medium text-(--portal-standard-text) mb-2">
                    First-party app templates
                  </legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {COMMON_TEMPLATES.map((tpl) => {
                      const checked = form.dataverse.templates.includes(tpl.value)
                      return (
                        <label
                          key={tpl.value}
                          className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-sm text-(--portal-standard-text) cursor-pointer rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 hover:bg-(--portal-standard-border)/30"
                        >
                          <input
                            aria-describedby={issues?.dataverse ? `${fieldId('dataverse')}-error` : undefined}
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTemplate(tpl.value)}
                            className="h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-action) focus:ring-(--portal-standard-focus)"
                          />
                          <span>{tpl.label}</span>
                          <span className="col-start-2 break-all text-xs font-mono text-(--portal-standard-muted)">{tpl.value}</span>
                        </label>
                      )
                    })}
                  </div>
                </fieldset>
              </div>
            )}
          </section>

          {/* Requester / business justification */}
          <section id={fieldId('requester')} tabIndex={-1} aria-labelledby="environment-request-requester-heading" aria-describedby={issues?.requester ? `${fieldId('requester')}-error` : undefined} className="portal-card p-6">
            <h2 id="environment-request-requester-heading" className="text-lg font-semibold text-(--portal-standard-text) dark:text-white mb-1">Requester</h2>
            <p className="text-xs text-(--portal-standard-muted) mb-4">
              Your name and email are taken automatically from your signed-in Entra ID account.
            </p>
            {issues?.requester && (
              <p id={`${fieldId('requester')}-error`} className="mb-2 text-sm text-(--portal-standard-danger-text)">
                {issues.requester.join(' ')}
              </p>
            )}

            <div className="grid grid-cols-1 gap-4">
              <div>
                <Field
                  name="requester.businessJustification"
                  label="Business justification"
                  required
                  hint="Minimum 10 characters."
                  error={fieldError(issues, 'requester.businessJustification')}
                >
                  <textarea
                    aria-describedby={issues?.requester ? `${fieldId('requester')}-error` : undefined}
                    value={form.requester.businessJustification}
                    onChange={(e) => updateRequester('businessJustification', e.target.value)}
                    rows={3}
                    minLength={10}
                    maxLength={2000}
                    required
                    placeholder="Why is this environment needed, and what workload will run in it?"
                    className={inputClass}
                  />
                </Field>
              </div>
            </div>
          </section>

          {/* Preview & actions */}
          <section className="portal-card p-6">
            <details>
              <summary className="cursor-pointer text-sm font-medium text-(--portal-standard-text)">
                Preview JSON payload sent to the Logic App
              </summary>
              <pre className="mt-3 p-3 rounded bg-(--portal-standard-surface) border border-(--portal-standard-border) text-xs overflow-auto text-(--portal-standard-text)">
                {JSON.stringify(payloadPreview, null, 2)}
              </pre>
            </details>

            <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
              {billingOptionsLoading && (
                <p id="environment-request-submit-status" role="status" className="text-xs text-(--portal-standard-muted)">
                  Loading billing options...
                </p>
              )}
              <Link href="/power-platform/environments" className="portal-btn portal-btn-secondary">
                Cancel
              </Link>
              <button
                type="submit"
                disabled={submitDisabled}
                aria-describedby={billingOptionsLoading ? 'environment-request-submit-status' : undefined}
                className="portal-btn portal-btn-primary"
              >
                <CloudArrowUpIcon className="h-4 w-4" />
                {submission.kind === 'submitting' ? 'Submitting…' : 'Submit request'}
              </button>
            </div>
          </section>
        </form>
      </div>
    </div>
  )
}

const inputClass =
  'block w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)'

function Field({
  name,
  label,
  required,
  hint,
  error,
  children,
}: {
  name: string
  label: string
  required?: boolean
  hint?: string
  error?: string | null
  children: ReactElement<{ id?: string; 'aria-describedby'?: string; 'aria-invalid'?: AriaAttributes['aria-invalid'] }>
}) {
  const id = fieldId(name)
  const describedBy = [children.props['aria-describedby'], hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-(--portal-standard-text) mb-1">
        {label}
        {required && <><span aria-hidden="true" className="text-(--portal-standard-danger-text) ml-0.5">*</span><span className="sr-only"> (required)</span></>}
      </label>
      {cloneElement(children, { id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-(--portal-standard-muted)">{hint}</p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-(--portal-standard-danger-text)">{error}</p>
      )}
    </div>
  )
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-(--portal-standard-text) cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-action) focus:ring-(--portal-standard-focus)"
      />
      <span>{label}</span>
    </label>
  )
}
