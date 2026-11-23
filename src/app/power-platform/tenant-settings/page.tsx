'use client'

import { useApiData } from '@/lib/apiClient'
import { Cog6ToothIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { useEffect, useRef, useState } from 'react'

// ─── Inline toggle switch (boolean settings) ──────────────────────────────
function ToggleSwitch({
  on,
  disabled,
  busy,
  onChange,
  ariaLabel,
}: {
  on: boolean
  disabled?: boolean
  busy?: boolean
  onChange: (next: boolean) => void
  ariaLabel: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={ariaLabel}
      disabled={disabled || busy}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) ${
        on ? 'bg-(--portal-standard-action)' : 'bg-(--portal-standard-muted)'
      } ${disabled || busy ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:opacity-90'}`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
          on ? 'translate-x-[18px]' : 'translate-x-0.5'
        }`}
      />
      {busy && (
        <span className="absolute -right-5 top-0.5 inline-block h-3.5 w-3.5 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin" />
      )}
    </button>
  )
}

// Settings descriptions mapping for user-friendly display.
// Coverage verified against the Power Platform Terraform provider schema:
//   https://microsoft.github.io/terraform-provider-power-platform/resources/tenant_settings/
// Each entry links to its Microsoft Learn documentation (or the BAP API reference
// for properties not yet documented in the admin guide).
const LIST_TENANT_SETTINGS_DOC = 'https://learn.microsoft.com/power-platform/admin/list-tenantsettings#definitions'

const SETTINGS_INFO = {
  // ── Top-level settings ─────────────────────────────────────────────
  'walkMeOptOut': {
    name: 'WalkMe opt out',
    description: 'Legacy setting that is no longer used by the platform',
    category: 'Legacy',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'disableNPSCommentsReachout': {
    name: 'Disable NPS comments reachout',
    description: 'Disable re-surveying users who left prior feedback via NPS prompts in Power Platform',
    category: 'User Experience',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/tenant-settings'
  },
  'disableNewsletterSendout': {
    name: 'Disable newsletter sendout',
    description: 'Disable the newsletter sendout feature',
    category: 'Communications',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/tenant-settings'
  },
  'disableEnvironmentCreationByNonAdminUsers': {
    name: 'Restrict environment creation',
    description: 'Restrict all environments to be created by tenant admins, Power Platform admins, or Dynamics 365 service admins only',
    category: 'Environment Management',
    recommendedValue: true,
    recommendedLabel: 'Enabled',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/control-environment-creation'
  },
  'disablePortalsCreationByNonAdminUsers': {
    name: 'Restrict portals creation',
    description: 'Restrict all portals to be created by tenant admins, Power Platform admins, or Dynamics 365 service admins only',
    category: 'Environment Management',
    recommendedValue: 'review',
    recommendedLabel: 'Review',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/control-environment-creation'
  },
  'disableSurveyFeedback': {
    name: 'Disable survey feedback',
    description: 'Disable all NPS survey feedback prompts in Power Platform',
    category: 'User Experience',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/tenant-settings'
  },
  'disableTrialEnvironmentCreationByNonAdminUsers': {
    name: 'Restrict trial environment creation',
    description: 'Restrict all trial environments to be created by tenant admins, Power Platform admins, or Dynamics 365 service admins only',
    category: 'Environment Management',
    recommendedValue: true,
    recommendedLabel: 'Enabled',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/control-environment-creation'
  },
  'disableCapacityAllocationByEnvironmentAdmins': {
    name: 'Disable capacity allocation by environment admins',
    description: 'Disable capacity allocation by environment administrators',
    category: 'Capacity Management',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/capacity-add-on#control-who-can-allocate-add-on-capacity'
  },
  'disableSupportTicketsVisibleByAllUsers': {
    name: 'Restrict support ticket visibility',
    description: 'When enabled, only allows users with Support page access to see support requests created by other users in the tenant',
    category: 'Support',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/tenant-settings'
  },

  // ── Search ─────────────────────────────────────────────────────────
  'powerPlatform.search.disableDocsSearch': {
    name: 'Disable documentation search',
    description: 'When enabled, users see a message that Microsoft Learn and documentation search categories have been turned off',
    category: 'Search',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.search.disableCommunitySearch': {
    name: 'Disable community search',
    description: 'When enabled, users see a message that community and blog search categories have been turned off',
    category: 'Search',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.search.disableBingVideoSearch': {
    name: 'Disable video search',
    description: 'When enabled, users see a message that video search categories have been turned off',
    category: 'Search',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── Teams Integration ──────────────────────────────────────────────
  'powerPlatform.teamsIntegration.shareWithColleaguesUserLimit': {
    name: 'Teams share with colleagues user limit',
    description: 'Maximum number of users in a security group used to share an app built using Power Apps on Microsoft Teams',
    category: 'Teams Integration',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── Power Apps ─────────────────────────────────────────────────────
  'powerPlatform.powerApps.disableShareWithEveryone': {
    name: 'Disable share with everyone',
    description: 'Turn off the "Share with everyone" capability for non-admin users in all Power Apps',
    category: 'Power Apps',
    recommendedValue: true,
    recommendedLabel: 'Enabled',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerApps.enableGuestsToMake': {
    name: 'Enable guests to create apps',
    description: 'Allow guest users in your tenant to create Power Apps',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerApps.disableMembersIndicator': {
    name: 'Disable members indicator',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerApps.disableMakerMatch': {
    name: 'Disable maker match',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerApps.disableUnusedLicenseAssignment': {
    name: 'Disable unused license assignment',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerApps.disableCreateFromImage': {
    name: 'Disable create from image',
    description: 'Prevent people from using AI to generate an app based on an image',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerApps.disableCreateFromFigma': {
    name: 'Disable create from Figma',
    description: 'Prevent people from creating a canvas app based on a Figma file',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  // BAP API uses the capitalised property name "DisableConnectionSharingWithEveryone"
  'powerPlatform.powerApps.DisableConnectionSharingWithEveryone': {
    name: 'Disable connection sharing with everyone',
    description: 'Prevent non-admin users from sharing connections with everyone in the tenant',
    category: 'Power Apps',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── Power Automate ─────────────────────────────────────────────────
  'powerPlatform.powerAutomate.disableCopilot': {
    name: 'Disable Power Automate Copilot',
    description: 'Disable cloud flows copilot in Power Automate',
    category: 'Power Automate',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.powerAutomate.disableCopilotWithBing': {
    name: 'Disable Copilot with Bing',
    description: 'Disable the copilot-enhanced help feature within Power Automate that enhances answers through Bing Search',
    category: 'Power Automate',
    learnMoreUrl: 'https://learn.microsoft.com/power-automate/desktop-flows/copilot-in-power-automate-for-desktop'
  },
  'powerPlatform.powerAutomate.disableFlowRunResubmission': {
    name: 'Disable flow run resubmission',
    description: 'When enabled, Power Automate cloud flows with instant triggers cannot use the flow run resubmission function',
    category: 'Power Automate',
    learnMoreUrl: 'https://learn.microsoft.com/power-automate/how-tos-bulk-resubmit#resubmit-flow-runs'
  },

  // ── Environments ───────────────────────────────────────────────────
  'powerPlatform.environments.preferredEnvironmentLocation': {
    name: 'Preferred environment location',
    description: 'Default location (Geo) for environments created without a location specified, including Teams environments',
    category: 'Environment Management',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.environments.disablePreferredDataLocationForTeamsEnvironment': {
    name: 'Ignore Teams group data location',
    description: 'Ignore the Teams group-preferred data location when provisioning a Teams environment',
    category: 'Environment Management',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── Governance ─────────────────────────────────────────────────────
  'powerPlatform.governance.disableAdminDigest': {
    name: 'Disable admin digest',
    description: 'Disable the weekly admin digest email for Managed Environments',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/managed-environment-usage-insights'
  },
  'powerPlatform.governance.disableDeveloperEnvironmentCreationByNonAdminUsers': {
    name: 'Restrict developer environment creation',
    description: 'Restrict all developer environments to be created by tenant admins, Power Platform admins, or Dynamics 365 service admins only',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/control-environment-creation'
  },
  'powerPlatform.governance.enableDefaultEnvironmentRouting': {
    name: 'Enable default environment routing',
    description: 'Enable the Default Environment routing feature that creates personal, developer environments for new makers',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/default-environment-routing'
  },
  'powerPlatform.governance.environmentRoutingAllMakers': {
    name: 'Environment Routing — All Makers',
    description: 'Choose who can be routed to a new personal developer environment (all makers = true, new makers only = false)',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/default-environment-routing'
  },
  'powerPlatform.governance.environmentRoutingTargetEnvironmentGroupId': {
    name: 'Environment routing target environment group',
    description: 'Assign newly created personal developer environments to a specific environment group',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/default-environment-routing'
  },
  'powerPlatform.governance.environmentRoutingTargetSecurityGroupId': {
    name: 'Environment routing target security group',
    description: 'Restrict routing to members of the specified security group (00000000-0000-0000-0000-000000000000 allows all users)',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/default-environment-routing'
  },
  'powerPlatform.governance.policy.enableDesktopFlowDataPolicyManagement': {
    name: 'Enable desktop flow DLP management',
    description: 'Allow admins to view and manage desktop flow action groups in DLP policies in the Power Platform admin center',
    category: 'Governance',
    learnMoreUrl: 'https://learn.microsoft.com/power-automate/prevent-data-loss#data-loss-prevention-for-desktop-flows-preview'
  },

  // ── Licensing ──────────────────────────────────────────────────────
  'powerPlatform.licensing.disableBillingPolicyCreationByNonAdminUsers': {
    name: 'Disable billing policy creation by non-admin users',
    description: 'Legacy setting that is no longer used by the platform',
    category: 'Licensing',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.licensing.disableUseOfUnassignedAIBuilderCredits': {
    name: 'Disable unassigned AI Builder credits',
    description: 'Prevent use of unallocated AI Builder credits in environments without allocated credits',
    category: 'Licensing',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.licensing.enableTenantCapacityReportForEnvironmentAdmins': {
    name: 'Enable capacity reports for environment admins',
    description: 'Allow tenant, Power Platform, or Dynamics 365 admins to grant permissions to environment administrators to view the Capacity summary tab',
    category: 'Licensing',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.licensing.storageCapacityConsumptionWarningThreshold': {
    name: 'Storage capacity consumption warning threshold',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'Licensing',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  // BAP API uses the capitalised property name "EnableTenantLicensingReportForEnvironmentAdmins"
  'powerPlatform.licensing.EnableTenantLicensingReportForEnvironmentAdmins': {
    name: 'Enable licensing reports for environment admins',
    description: 'Allow tenant, Power Platform, or Dynamics 365 admins to grant permissions to environment administrators to view tenant-scoped license reports',
    category: 'Licensing',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  // BAP API uses the capitalised property name "ApplyAutoClaimToOnlyManagedEnvironments"
  'powerPlatform.licensing.ApplyAutoClaimToOnlyManagedEnvironments': {
    name: 'Apply auto-claim to Managed Environments only',
    description: 'Choose if license auto-claim policies are applied on Managed Environments or all environments, including standard ones',
    category: 'Licensing',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── Champions ──────────────────────────────────────────────────────
  'powerPlatform.champions.disableChampionsInvitationReachout': {
    name: 'Disable champions invitation reachout',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'Champions',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.champions.disableSkillsMatchInvitationReachout': {
    name: 'Disable skills match invitation reachout',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'Champions',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── Intelligence / AI ──────────────────────────────────────────────
  'powerPlatform.intelligence.disableCopilot': {
    name: 'Disable Copilot',
    description: 'Prevent canvas editors and admins from getting AI-powered answers to how-to questions',
    category: 'AI & Intelligence',
    learnMoreUrl: 'https://learn.microsoft.com/power-apps/maker/canvas-apps/ai-overview'
  },
  'powerPlatform.intelligence.enableOpenAiBotPublishing': {
    name: 'Enable OpenAI bot publishing',
    description: 'Reserved for future use — not currently enforced by the platform',
    category: 'AI & Intelligence',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },
  'powerPlatform.intelligence.disableCopilotFeedback': {
    name: 'Allow Copilot feedback',
    description: 'When using Copilot in Power Apps, allow users to submit feedback to Microsoft. The setting name is inverted from its meaning: false (the default) means feedback is not allowed',
    category: 'AI & Intelligence',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/transparency-note-copilot-data-sharing'
  },
  'powerPlatform.intelligence.disableCopilotFeedbackMetadata': {
    name: 'Disable Copilot feedback metadata',
    description: 'When using Copilot in Power Apps, prevent users from sharing their prompts, questions, and requests with Microsoft',
    category: 'AI & Intelligence',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/transparency-note-copilot-data-sharing'
  },

  // ── Model Experimentation ──────────────────────────────────────────
  'powerPlatform.modelExperimentation.enableModelDataSharing': {
    name: 'Enable model data sharing',
    description: 'Allow Microsoft to read Power Automate Copilot AI feature customer data (inputs and outputs) and provide improved models',
    category: 'AI & Intelligence',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/transparency-note-copilot-data-sharing'
  },
  'powerPlatform.modelExperimentation.disableDataLogging': {
    name: 'Disable data logging',
    description: 'Disable data logging and remove all data logged for Power Automate Copilot AI feature customer data',
    category: 'AI & Intelligence',
    learnMoreUrl: 'https://learn.microsoft.com/power-platform/admin/enable-use-comprehensive-auditing?tabs=new'
  },

  // ── Catalog ────────────────────────────────────────────────────────
  'powerPlatform.catalogSettings.powerCatalogAudienceSetting': {
    name: 'Power Catalog audience setting',
    description: 'Reserved for future use — no enforcement is currently driven by this setting',
    category: 'Catalog',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  },

  // ── User Management ────────────────────────────────────────────────
  'powerPlatform.userManagementSettings.enableDeleteDisabledUserInAllEnvironments': {
    name: 'Enable delete disabled user in all environments',
    description: 'Allow admins to remove disabled users from all Dataverse environments in the tenant',
    category: 'User Management',
    learnMoreUrl: LIST_TENANT_SETTINGS_DOC
  }
  // __TENANT_SETTINGS_INFO_END__ (do not remove — sync script inserts new settings above this marker)
}

export default function PowerPlatformTenantSettingsPage() {
  // Use SWR for data fetching with automatic caching and error handling
  const { data: tenantSettings, error: fetchError, isLoading, isValidating, mutate } = useApiData('/api/power-platform/tenant-settings', {
    dedupingInterval: 60000, // Cache for 60 seconds (settings don't change frequently)
  })

  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('All')
  const [collapsedCategories, setCollapsedCategories] = useState(new Set())

  // Save state per setting key
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<{ key: string; message: string } | null>(null)
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null)

  // Inline editor state (for string / number values)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState<string>('')

  // Persist a single setting change to the backend.
  // For booleans (toggle): pass nextValue. For text/number: read from editingValue.
  const saveSetting = async (key: string, nextValue: unknown): Promise<boolean> => {
    if (savingKey !== null) return false
    setSavingKey(key)
    setSaveError(null)
    setSaveSuccess(null)
    try {
      const res = await fetch('/api/power-platform/tenant-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates: [{ key, value: nextValue }] }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json?.error) {
        const message = json?.error || `Failed to update (HTTP ${res.status})`
        setSaveError({ key, message })
        return false
      }
      // BAP returns the updated settings DTO; prefer it over a refetch.
      if (json?.data) {
        mutate(json.data, false)
      } else {
        mutate()
      }
      setSaveSuccess(key)
      // Clear the success indicator after a short delay.
      setTimeout(() => {
        setSaveSuccess((current) => (current === key ? null : current))
      }, 2000)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setSaveError({ key, message })
      return false
    } finally {
      setSavingKey(null)
    }
  }

  const beginEdit = (key: string, currentValue: unknown) => {
    setEditingKey(key)
    setEditingValue(currentValue === null || currentValue === undefined ? '' : String(currentValue))
    setSaveError(null)
  }

  const cancelEdit = () => {
    setEditingKey(null)
    setEditingValue('')
  }

  // Commit the inline editor's value. `kind` determines how to coerce.
  const commitEdit = async (key: string, kind: 'number' | 'string') => {
    const raw = editingValue.trim()
    let next: number | string | null
    if (raw === '') {
      next = null
    } else if (kind === 'number') {
      const n = Number(raw)
      if (!Number.isFinite(n)) {
        setSaveError({ key, message: 'Invalid number' })
        return
      }
      next = n
    } else {
      next = raw
    }
    const saved = await saveSetting(key, next)
    if (saved) {
      setEditingKey(null)
      setEditingValue('')
    }
  }

  // Extract error details (including setup info if available)
  const error = fetchError ? (fetchError.message || 'Failed to load tenant settings') : null
  let errorData = null
  if (fetchError?.info) {
    try {
      errorData = JSON.parse(fetchError.info)
    } catch {
      // If parsing fails, info is just text
      errorData = { details: fetchError.info }
    }
  }

  // Every category starts collapsed on first load so the grid opens as a compact
  // index the admin expands on demand. Later refreshes and saves keep the
  // admin's expanded categories.
  const initializedCollapse = useRef(false)
  useEffect(() => {
    if (tenantSettings && !initializedCollapse.current) {
      initializedCollapse.current = true
      setCollapsedCategories(new Set(Object.values(SETTINGS_INFO).map(info => info.category)))
    }
  }, [tenantSettings])

  // Function to get nested value from object path
  const getNestedValue = (obj: any, path: string) => {
    return path.split('.').reduce((current, key) => current?.[key], obj)
  }

  // Function to format value for display
  const formatValue = (value: any) => {
    if (value === null || value === undefined) {
      return 'Not Set'
    } else if (typeof value === 'boolean') {
      return value ? 'Enabled' : 'Disabled'
    } else if (typeof value === 'number') {
      return value.toLocaleString()
    } else {
      return String(value)
    }
  }

  // Function to get status color based on value
  const getStatusColor = (value: any, settingKey: string): string => {
    if (typeof value === 'boolean') {
      // Most "disable" settings are better when false (disabled = false means enabled)
      if (settingKey.includes('disable') || settingKey.includes('Disable')) {
        return value ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-success-text)'
      } else {
        return value ? 'text-(--portal-standard-success-text)' : 'text-(--portal-standard-danger-text)'
      }
    }
    return 'text-(--portal-standard-text)'
  }

  // Function to process settings into flat array
  const processSettings = (): Array<{
    key: string
    name: string
    description: string
    category: string
    value: any
    formattedValue: string
    recommendedValue?: any
    recommendedLabel?: string
    learnMoreUrl?: string
  }> => {
    if (!tenantSettings) return []
    
    const settings: Array<{
      key: string
      name: string
      description: string
      category: string
      value: any
      formattedValue: string
      recommendedValue?: any
      recommendedLabel?: string
      learnMoreUrl?: string
    }> = []
    
    Object.keys(SETTINGS_INFO).forEach(key => {
      const value = getNestedValue(tenantSettings, key)
      const info = SETTINGS_INFO[key as keyof typeof SETTINGS_INFO]
      
      if (value !== undefined) {
        settings.push({
          key,
          name: info.name,
          description: info.description,
          category: info.category,
          value: value,
          formattedValue: formatValue(value),
          recommendedValue: 'recommendedValue' in info ? info.recommendedValue : undefined,
          recommendedLabel: 'recommendedLabel' in info ? info.recommendedLabel : undefined,
          learnMoreUrl: 'learnMoreUrl' in info ? info.learnMoreUrl : undefined
        })
      }
    })
    
    return settings.sort((a, b) => a.name.localeCompare(b.name))
  }

  const allSettings = processSettings()

  // Filter settings based on search and category
  const filteredSettings = allSettings.filter(setting => {
    const matchesSearch = !searchTerm || 
      setting.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      setting.description.toLowerCase().includes(searchTerm.toLowerCase()) ||
      setting.category.toLowerCase().includes(searchTerm.toLowerCase())
    
    const matchesCategory = selectedCategory === 'All' || setting.category === selectedCategory
    
    return matchesSearch && matchesCategory
  })

  // Group filtered settings by category
  const groupedSettings = filteredSettings.reduce((groups: Record<string, typeof filteredSettings>, setting) => {
    const category = setting.category
    if (!groups[category]) {
      groups[category] = []
    }
    groups[category].push(setting)
    return groups
  }, {} as Record<string, typeof filteredSettings>)

  // Sort categories with specific order
  const sortedCategories = Object.keys(groupedSettings).sort((a, b) => {
    // Define the exact order requested
    const priorityOrder = [
      'Governance',
      'AI & Intelligence',
      'Environment Management',
      'Power Apps',
      'Power Automate',
      'Capacity',
      'Licensing',
      'Legacy' // Always last
    ]
    
    const aIndex = priorityOrder.indexOf(a)
    const bIndex = priorityOrder.indexOf(b)
    
    // Legacy always goes last
    if (a === 'Legacy') return 1
    if (b === 'Legacy') return -1
    
    // If both are in priority list, sort by priority
    if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex
    
    // If only one is in priority list, it goes first
    if (aIndex !== -1) return -1
    if (bIndex !== -1) return 1
    
    // Everything else sorts alphabetically (between priority and Legacy)
    return a.localeCompare(b)
  })

  // Get unique categories
  const categories = ['All', ...new Set(allSettings.map(s => s.category))].sort()

  // Function to toggle category collapse state
  const toggleCategory = (category: string) => {
    const newCollapsed = new Set(collapsedCategories)
    if (newCollapsed.has(category)) {
      newCollapsed.delete(category)
    } else {
      newCollapsed.add(category)
    }
    setCollapsedCategories(newCollapsed)
  }

  return (
    <div className="p-4 min-w-0 flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* The page-level scroller. Individual category cards must never add
            their own scrollbar — see the settings list below. */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Page Header */}
          <PageHeader
            title="Power Platform tenant settings"
            description="Tenant-wide configuration and governance controls. Changes apply to every environment."
            icon={Cog6ToothIcon}
            accent="blue"
            className="!mb-6"
            onRefresh={() => mutate()}
            refreshing={isLoading || isValidating}
          />
      
      {isLoading && (
        <div role="status" className="flex items-center justify-center p-4 sm:p-6 md:p-8">
          <div aria-hidden="true" className="animate-spin motion-reduce:animate-none rounded-full h-12 w-12 border-t-2 border-b-2 border-(--portal-standard-info-text)"></div>
          <span className="ml-3 text-lg text-(--portal-standard-muted)">Loading tenant settings…</span>
        </div>
      )}
      
      {error && (
        <div role="alert" className="p-4 sm:p-6 portal-card rounded-lg mb-6">
          <h3 className="text-lg font-semibold text-(--portal-standard-text) mb-3">
            {errorData?.needsSetup ? '⚙️ Setup required' : '⚠️ Could not load tenant settings'}
          </h3>
          
          {errorData?.needsSetup ? (
            <>
              <p className="text-(--portal-standard-text) mb-4">
                The app needs to be registered as an admin management application to access the BAP API.
              </p>
              <div className="bg-(--portal-standard-surface) p-4 rounded border border-(--portal-standard-border) mb-4">
                <p className="text-sm text-(--portal-standard-text) mb-3">
                  <strong className="text-(--portal-standard-info-text)">One-time setup required:</strong>
                </p>
                <p className="text-sm text-(--portal-standard-muted) mb-3">
                  Run this PowerShell command with Power Platform Admin privileges:
                </p>
                <code className="block bg-(--portal-standard-panel) p-3 rounded text-xs font-mono overflow-x-auto text-(--portal-standard-success-text)">
                  New-PowerAppManagementApp -ApplicationId {process.env.NEXT_PUBLIC_CLIENT_ID || 'YOUR_CLIENT_ID'}
                </code>
                <p className="text-xs text-(--portal-standard-muted) mt-3">
                  After registration, wait ~30 seconds and refresh this page.
                </p>
              </div>
            </>
          ) : (
            <>
              <p className="text-(--portal-standard-text) mb-4">
                {errorData?.message || error}
              </p>
              {errorData?.details && (
                <details className="text-xs text-(--portal-standard-muted) mt-2">
                  <summary className="cursor-pointer font-semibold hover:text-(--portal-standard-text)">Error details</summary>
                  <pre className="mt-2 p-2 bg-(--portal-standard-surface) rounded overflow-x-auto text-(--portal-standard-danger-text)">
                    {errorData.details}
                  </pre>
                </details>
              )}
            </>
          )}
          <button type="button" onClick={() => void mutate()} className="portal-btn portal-btn-secondary mt-4">
            Try again
          </button>
        </div>
      )}
      
      {!isLoading && !error && tenantSettings && (
        <>
          {/* Search and Filter Controls */}
          <div className="mb-6 space-y-4">
            {/* Search Input */}
            <div className="flex gap-4 items-center">
              <div className="flex-1 max-w-md relative">
                <svg aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-(--portal-standard-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  aria-label="Search settings"
                  type="search"
                  placeholder="Search settings…"
                  className="portal-input w-full pl-10 pr-4 py-2.5 rounded-lg"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="portal-btn portal-btn-secondary"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Category Filter Pills */}
            <div role="group" aria-label="Filter by category" className="flex flex-wrap gap-2">
              {categories.map(category => {
                const isLegacy = category === 'Legacy'
                const categoryCount = category === 'All' ? allSettings.length : allSettings.filter(s => s.category === category).length
                return (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={selectedCategory === category}
                    onClick={() => setSelectedCategory(category)}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                      selectedCategory === category
                        ? 'bg-(--portal-standard-info-text)/20 text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/50'
                        : 'bg-(--portal-standard-surface) text-(--portal-standard-muted) border border-(--portal-standard-border) hover:text-(--portal-standard-text)'
                    } ${isLegacy && selectedCategory !== category ? 'opacity-60' : ''}`}
                  >
                    {category}
                    {category !== 'All' && (
                      <span className="ml-2 text-xs opacity-70">
                        ({categoryCount})
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Expand/Collapse All Controls */}
          {selectedCategory === 'All' && (
            <div className="mb-4 flex gap-2">
              <button
                type="button"
                onClick={() => setCollapsedCategories(new Set())}
                className="portal-btn portal-btn-secondary"
              >
                Expand all
              </button>
              <button
                type="button"
                onClick={() => setCollapsedCategories(new Set(Object.keys(groupedSettings)))}
                className="portal-btn portal-btn-secondary"
              >
                Collapse all
              </button>
            </div>
          )}

          {/* Settings List - Grouped by Category */}
          {selectedCategory === 'All' ? (
            // Show all categories in a grid layout
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
              {sortedCategories.map((category: string) => {
                const isLegacy = category === 'Legacy'
                const settingsCount = groupedSettings[category].length
                
                const isCollapsed = collapsedCategories.has(category)

                return (
                  <div 
                    key={category}
                    title="Applies tenant-wide and affects all environments"
                    className={`group portal-card border border-(--portal-standard-border) rounded-lg overflow-hidden flex flex-col transition-colors duration-200 ${isLegacy ? 'opacity-60' : ''}`}
                  >
                    {/* Category Header - Clickable to expand/collapse */}
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      className="w-full text-left px-4 py-3 bg-(--portal-standard-surface) border-b border-(--portal-standard-border) cursor-pointer transition-colors hover:bg-(--portal-standard-border)/40 relative"
                      onClick={() => toggleCategory(category)}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <svg className={`w-4 h-4 shrink-0 transition-transform duration-200 ${isCollapsed ? 'rotate-0' : 'rotate-90'} ${isLegacy ? 'text-(--portal-standard-muted)' : 'text-(--portal-standard-muted)'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                          </svg>
                          <h2 className="text-sm font-bold uppercase tracking-wider truncate text-(--portal-standard-info-text)">
                            {category}
                          </h2>
                        </div>
                        <span className="shrink-0 inline-flex items-center px-2 py-1 rounded text-xs font-medium bg-(--portal-standard-panel) text-(--portal-standard-muted)">
                          {settingsCount} setting{settingsCount !== 1 ? 's' : ''}
                        </span>
                      </div>
                      {/* Micro-metadata subtitle */}
                      <p className={`text-xs mt-1 ${isLegacy ? 'text-(--portal-standard-muted)' : 'text-(--portal-standard-muted)'}`}>
                        {category === 'Governance' && 'Compliance, security, and access controls'}
                        {category === 'AI & Intelligence' && 'Copilot, AI Builder, and generative AI features'}
                        {category === 'Environment Management' && 'Creation, lifecycle, and capacity settings'}
                        {category === 'Power Apps' && 'Canvas and model-driven app configuration'}
                        {category === 'Power Automate' && 'Flow execution, connectors, and RPA'}
                        {category === 'Communications' && 'Email, notifications, and survey settings'}
                        {category === 'User Experience' && 'Interface, branding, and welcome screens'}
                        {category === 'Licensing' && 'Trial plans and capacity allocations'}
                        {category === 'Capacity Management' && 'Add-on capacity allocation controls'}
                        {category === 'Search' && 'Help and in-product search categories'}
                        {category === 'Support' && 'Support ticket visibility and access'}
                        {category === 'Teams Integration' && 'Power Apps in Microsoft Teams'}
                        {category === 'Champions' && 'Champions program invitations and skills match'}
                        {category === 'Catalog' && 'Power Platform catalog audience settings'}
                        {category === 'User Management' && 'Cross-environment user lifecycle controls'}
                        {category === 'Legacy' && 'Deprecated settings for backward compatibility'}
                        {!['Governance', 'AI & Intelligence', 'Environment Management', 'Power Apps', 'Power Automate', 'Communications', 'User Experience', 'Licensing', 'Capacity Management', 'Search', 'Support', 'Teams Integration', 'Champions', 'Catalog', 'User Management', 'Legacy'].includes(category) && 'Tenant-wide configuration'}
                      </p>
                    </button>
                    
                    {/* Settings in Category — expands inline; the page scroller
                        is the only scroller, so no max-height/overflow here. */}
                    {!isCollapsed && (
                      <div className="divide-y divide-(--portal-standard-border)">
                        {groupedSettings[category].map((setting: any) => (
                          <div key={setting.key} className="relative p-3 hover:bg-(--portal-standard-border)/20 transition-colors">
                            {setting.learnMoreUrl && (
                              <a
                                href={setting.learnMoreUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="absolute top-2 right-2 inline-flex items-center justify-center h-5 w-5 rounded-full bg-(--portal-standard-info-text) text-(--portal-standard-panel) text-[11px] font-bold leading-none shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) transition-colors"
                                title="Learn more about this setting"
                                aria-label={`Learn more about ${setting.name}`}
                              >
                                <span aria-hidden="true">?</span>
                              </a>
                            )}
                            <div className="flex flex-col gap-2">
                              <div className="flex-1 min-w-0 pr-7">
                                <div className="flex items-center gap-2 mb-1">
                                  <h3 className={`text-sm font-medium ${isLegacy ? 'text-(--portal-standard-muted)' : 'text-(--portal-standard-text)'}`}>
                                    {setting.name}
                                  </h3>
                                </div>
                                <p className={`text-xs mb-2 line-clamp-2 ${isLegacy ? 'text-(--portal-standard-muted)' : 'text-(--portal-standard-muted)'}`}>
                                  {setting.description}
                                </p>
                              </div>
                              <div className="flex items-center justify-between">
                                {setting.recommendedValue !== undefined && (
                                  <div className="text-xs">
                                    <span className="text-(--portal-standard-muted)">Recommended: </span>
                                    <span className="font-medium text-(--portal-standard-warning-text)">
                                      {setting.recommendedLabel || formatValue(setting.recommendedValue)}
                                    </span>
                                  </div>
                                )}
                                <div className="text-xs ml-auto flex items-center gap-2">
                                  <span className="text-(--portal-standard-muted)">Current:</span>
                                  {typeof setting.value === 'boolean' ? (
                                    <>
                                      <span className={`font-medium ${getStatusColor(setting.value, setting.key)}`}>
                                        {setting.formattedValue}
                                      </span>
                                      <ToggleSwitch
                                        on={setting.value}
                                        busy={savingKey === setting.key}
                                        disabled={savingKey !== null && savingKey !== setting.key}
                                        ariaLabel={`Toggle ${setting.name}`}
                                        onChange={(next) => saveSetting(setting.key, next)}
                                      />
                                    </>
                                  ) : editingKey === setting.key ? (
                                    <span className="inline-flex items-center gap-1">
                                      <input
                                        aria-label={`Edit ${setting.name}`}
                                        type={typeof setting.value === 'number' ? 'number' : 'text'}
                                        value={editingValue}
                                        autoFocus
                                        onChange={(e) => setEditingValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            commitEdit(setting.key, typeof setting.value === 'number' ? 'number' : 'string')
                                          } else if (e.key === 'Escape') {
                                            cancelEdit()
                                          }
                                        }}
                                        className="portal-input w-28 px-2 py-0.5 rounded text-xs"
                                      />
                                      <button
                                        type="button"
                                        disabled={savingKey === setting.key}
                                        onClick={() => commitEdit(setting.key, typeof setting.value === 'number' ? 'number' : 'string')}
                                        className="portal-btn portal-btn-primary portal-btn-xs disabled:opacity-50"
                                      >
                                        {savingKey === setting.key ? '…' : 'Save'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={cancelEdit}
                                        className="portal-btn portal-btn-secondary portal-btn-xs"
                                      >
                                        Cancel
                                      </button>
                                    </span>
                                  ) : (
                                    <>
                                      <span className={`font-medium ${getStatusColor(setting.value, setting.key)}`}>
                                        {setting.formattedValue}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => beginEdit(setting.key, setting.value)}
                                        className="text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) underline decoration-dotted text-[11px]"
                                      >
                                        Edit
                                      </button>
                                    </>
                                  )}
                                  {saveSuccess === setting.key && (
                                    <span className="text-(--portal-standard-success-text) text-[11px]">✓ Saved</span>
                                  )}
                                </div>
                              </div>
                              {saveError && saveError.key === setting.key && (
                                <div className="mt-1 text-[11px] text-(--portal-standard-danger-text) break-words">
                                  {saveError.message}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            // Show single category
            <div className="space-y-4">
              {filteredSettings.map((setting: any) => {
                const isLegacy = setting.category === 'Legacy'
                return (
                  <div 
                    key={setting.key} 
                    className={`border border-(--portal-standard-border) rounded-lg p-4 portal-card transition-all ${isLegacy ? 'opacity-60' : ''}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-2">
                          <h3 className={`text-lg font-semibold ${isLegacy ? 'text-(--portal-standard-muted)' : 'text-(--portal-standard-text)'}`}>
                            {setting.name}
                          </h3>
                          {setting.learnMoreUrl && (
                            <a
                              href={setting.learnMoreUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center justify-center h-5 w-5 rounded-full bg-(--portal-standard-info-text) text-(--portal-standard-panel) text-[11px] font-bold leading-none shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) transition-colors"
                              title="Learn more about this setting"
                              aria-label={`Learn more about ${setting.name}`}
                            >
                              <span aria-hidden="true">?</span>
                            </a>
                          )}
                          <span className="inline-block px-2 py-1 text-xs font-medium rounded bg-(--portal-standard-surface) text-(--portal-standard-muted)">
                            {setting.category}
                          </span>
                        </div>
                        <p className={`mb-2 ${isLegacy ? 'text-(--portal-standard-muted)' : 'text-(--portal-standard-muted)'}`}>
                          {setting.description}
                        </p>
                        <div className="text-xs text-(--portal-standard-muted) font-mono">
                          Setting Key: {setting.key}
                        </div>
                      </div>
                      <div className="shrink-0">
                        <div className="text-right">
                          {setting.recommendedValue !== undefined && (
                            <div className="mb-3">
                              <div className="text-sm text-(--portal-standard-muted) mb-1">Recommended value</div>
                              <div className="text-lg font-semibold text-(--portal-standard-warning-text)">
                                {setting.recommendedLabel || formatValue(setting.recommendedValue)}
                              </div>
                            </div>
                          )}
                          <div className="text-sm text-(--portal-standard-muted) mb-1">Current Value</div>
                          {typeof setting.value === 'boolean' ? (
                            <div className="flex items-center justify-end gap-3">
                              <div className={`text-lg font-semibold ${getStatusColor(setting.value, setting.key)}`}>
                                {setting.formattedValue}
                              </div>
                              <ToggleSwitch
                                on={setting.value}
                                busy={savingKey === setting.key}
                                disabled={savingKey !== null && savingKey !== setting.key}
                                ariaLabel={`Toggle ${setting.name}`}
                                onChange={(next) => saveSetting(setting.key, next)}
                              />
                            </div>
                          ) : editingKey === setting.key ? (
                            <div className="flex items-center justify-end gap-2">
                              <input
                                aria-label={`Edit ${setting.name}`}
                                type={typeof setting.value === 'number' ? 'number' : 'text'}
                                value={editingValue}
                                autoFocus
                                onChange={(e) => setEditingValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    commitEdit(setting.key, typeof setting.value === 'number' ? 'number' : 'string')
                                  } else if (e.key === 'Escape') {
                                    cancelEdit()
                                  }
                                }}
                                className="portal-input w-48 px-2 py-1 rounded text-sm"
                              />
                              <button
                                type="button"
                                disabled={savingKey === setting.key}
                                onClick={() => commitEdit(setting.key, typeof setting.value === 'number' ? 'number' : 'string')}
                                className="portal-btn portal-btn-primary portal-btn-sm disabled:opacity-50"
                              >
                                {savingKey === setting.key ? 'Saving…' : 'Save'}
                              </button>
                              <button
                                type="button"
                                onClick={cancelEdit}
                                className="portal-btn portal-btn-secondary portal-btn-sm"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-end gap-3">
                              <div className={`text-lg font-semibold ${getStatusColor(setting.value, setting.key)}`}>
                                {setting.formattedValue}
                              </div>
                              <button
                                type="button"
                                onClick={() => beginEdit(setting.key, setting.value)}
                                className="text-sm text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) underline decoration-dotted"
                              >
                                Edit
                              </button>
                            </div>
                          )}
                          {saveSuccess === setting.key && (
                            <div className="mt-1 text-xs text-(--portal-standard-success-text) text-right">✓ Saved</div>
                          )}
                          {saveError && saveError.key === setting.key && (
                            <div className="mt-1 text-xs text-(--portal-standard-danger-text) text-right break-words max-w-xs">
                              {saveError.message}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          
          {filteredSettings.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-(--portal-standard-muted)">
              <svg className="w-12 h-12 mb-3 text-(--portal-standard-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <p className="text-sm">No settings match your search criteria.</p>
            </div>
          )}
        </>
      )}
        </div>
      </div>
    </div>
  )
}
