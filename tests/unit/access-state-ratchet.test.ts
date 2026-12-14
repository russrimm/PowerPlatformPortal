import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Ratchet for the pages that explain access with the shared access state
 * (`src/lib/accessState.ts` and `src/components/ui/access-state.tsx`).
 *
 * These pages used to show a machine code, a bare "Not permitted" or
 * "Unavailable", or a hand-written role sentence. A page that regresses to
 * guessing a cause from a status, or shows one of those strings again, fails
 * here. Add a page to the list when it adopts the shared state.
 */
const CONVERTED = [
  'src/app/power-platform/Overview.tsx',
  'src/app/power-platform/PosturePanel.tsx',
  'src/app/power-platform/governance/admin-activity/AdminActivityClient.tsx',
  'src/app/power-platform/governance/alerts/AlertsClient.tsx',
  'src/app/power-platform/governance/human-review/HumanReviewQueueClient.tsx',
  'src/app/power-platform/tenant-drift/TenantDriftClient.tsx',
  'src/app/power-platform/licensing/payg-guardrails/PaygGuardrailsClient.tsx',
  'src/app/power-platform/copilot-studio/CopilotStudioDashboard.tsx',
  'src/app/power-platform/inventory-reports/components/InventoryPresetReport.tsx',
  'src/app/power-platform/environments/components/ConversationModal.tsx',
  // Credit governance, environment limits, Copilot governance and report panels.
  'src/app/power-platform/licensing/payg-guardrails/components/EnvironmentLimitsPanel.tsx',
  'src/app/power-platform/copilot-studio/credit-governance/components/LicensingReportsPanel.tsx',
  'src/app/power-platform/copilot-governance/ExternalModelsPanel.tsx',
  'src/app/power-platform/copilot-governance/CopilotGovernancePanel.tsx',
  'src/app/power-platform/copilot-studio/user-prompt-report/UserPromptReportClient.tsx',
  'src/app/power-platform/inventory-reports/components/InventoryRelationshipsReport.tsx',
  'src/components/ui/load-error-notice.tsx',
]

/** Pages that only need the sign-in expiry or consent message, so they use the shared classifier. */
const RECOVERY_CLASSIFIER = [
  'src/app/power-platform/environments/request/page.tsx',
  'src/components/chat/ChatPendingActionCard.tsx',
]

const root = path.resolve(import.meta.dirname, '..', '..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')

const FORBIDDEN: Array<{ name: string; pattern: RegExp }> = [
  { name: 'the raw reauth_required code', pattern: /reauth_required/ },
  { name: 'a bare "Not permitted" label', pattern: /(['"`>])Not permitted(['"`<])/ },
  { name: 'a bare "Unavailable" label', pattern: /(['"`>])Unavailable(['"`<])/ },
  { name: 'a hand-written role gate', pattern: /Ask a portal administrator to assign it|need the Portal Operator or Portal Admin role|Contact your administrator|do not grant Power Platform navigation access/ },
  { name: 'a role or consent cause guessed from a bare 403', pattern: /status\s*===\s*403[^\n]*(role|consent|permission)/i },
  { name: 'a lumped consent guess for every unauthorized signal', pattern: /needs additional consent or admin rights/ },
  { name: 'a direct next-auth signIn call instead of the shared recovery', pattern: /\bsignIn\(/ },
  { name: 'a hand-written "Access denied" message', pattern: /['"`]Access denied[.'"`]/ },
]

describe('converted pages use the shared access state', () => {
  it('lists real files', () => {
    for (const file of [...CONVERTED, ...RECOVERY_CLASSIFIER]) expect(existsSync(path.join(root, file)), file).toBe(true)
  })

  it('reads an expired session or consent gap through the shared classifier', () => {
    for (const file of RECOVERY_CLASSIFIER) {
      const source = read(file)
      expect(source, file).toContain('classifyAuthFailure')
      expect(source, file).not.toMatch(/reauth_required/)
    }
  })

  it('renders the shared state for the failure it handles', () => {
    for (const file of CONVERTED) {
      expect(read(file), file).toMatch(/AccessStateNotice|accessStateForCause/)
    }
  })

  for (const { name, pattern } of FORBIDDEN) {
    it(`does not contain ${name}`, () => {
      const offenders = CONVERTED.filter(file => pattern.test(read(file)))
      expect(offenders).toEqual([])
    })
  }

  it('never reads a failed store as an empty or healthy result', () => {
    const server = [
      'src/app/api/power-platform/tenant-drift/route.ts',
      'src/app/api/power-platform/licensing/payg-guardrails/route.ts',
      'src/app/api/power-platform/licensing/payg-guardrails/addon/route.ts',
      'src/app/api/power-platform/alerts/route.ts',
      'src/lib/power-platform/posture.server.ts',
    ]
    // The best-effort readers return empty or default values on failure; these routes must use the strict ones.
    const lenient = /\b(getDriftBaseline|listDriftSnapshots|listGuardrails|listEvaluations|getCreditImport|getAddonState)\s*\(/
    const offenders = server.filter(file => lenient.test(read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')))
    expect(offenders).toEqual([])
    expect(read('src/app/api/power-platform/alerts/route.ts')).toContain('readAlertConfig')
  })
})
