import { z } from 'zod'

/**
 * Validation for pay-as-you-go guardrail configuration.
 *
 * Every bound here is deliberate. A guardrail is a kill switch for production
 * billing, so a typo that produces a nonsensical threshold must be rejected at
 * the boundary rather than discovered when environments go offline.
 */

/**
 * Power Platform environment IDs are not RFC 4122 UUIDs — they carry a
 * `Default-` prefix in some tenants and a trailing region discriminator in
 * others — so `z.string().uuid()` rejects real values. Match the shape the rest
 * of the codebase accepts instead.
 */
const environmentId = z
  .string()
  .trim()
  .min(1, 'Environment ID is required')
  .max(200)
  // No path separators: this value is interpolated into an upstream URL path.
  .regex(/^[A-Za-z0-9._@|-]+$/, 'Invalid environment ID')

const policyId = z
  .string()
  .trim()
  .min(1, 'Billing policy ID is required')
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/, 'Invalid billing policy ID')

/**
 * Money and credit ceilings. Non-negative and finite; the upper bound is a
 * sanity rail against a mis-keyed value (a fat-fingered extra zero should not
 * quietly create a budget that can never trip).
 */
const budgetAmount = z
  .number()
  .finite()
  .nonnegative('Budget cannot be negative')
  .max(1_000_000_000, 'Budget is implausibly large')

export const EnvironmentCapSchema = z
  .object({
    environmentId,
    environmentName: z.string().trim().max(300).optional(),
    maxAzureCost: budgetAmount.optional(),
    maxCopilotCredits: budgetAmount.optional(),
  })
  .refine(
    (cap) => cap.maxAzureCost !== undefined || cap.maxCopilotCredits !== undefined,
    // A cap with neither limit set can never trip, so it is silent dead
    // configuration that reads like protection. Reject it.
    { message: 'Set a cost cap, a credit cap, or both' }
  )

export const GuardrailUpsertSchema = z
  .object({
    policyId,
    policyName: z.string().trim().max(300).optional(),
    subscriptionId: z.string().trim().max(200).optional(),
    resourceGroup: z.string().trim().max(200).optional(),

    enabled: z.boolean(),

    budgetAmount: budgetAmount.optional(),
    currency: z.string().trim().length(3).optional(),
    creditBudget: budgetAmount.optional(),

    thresholdPercent: z
      .number()
      .int('Threshold must be a whole percentage')
      .min(1, 'Threshold must be at least 1%')
      .max(100, 'Threshold cannot exceed 100%'),

    action: z.enum(['unlink', 'alertOnly']),

    environmentCaps: z.array(EnvironmentCapSchema).max(100).optional(),
  })
  .refine(
    (g) =>
      // An enabled guardrail with no ceiling anywhere is armed but inert, which
      // is the most dangerous state: it looks protective on the page and does
      // nothing. Disabled guardrails may legitimately be blank drafts.
      !g.enabled ||
      g.budgetAmount !== undefined ||
      g.creditBudget !== undefined ||
      (g.environmentCaps?.length ?? 0) > 0,
    { message: 'An enabled guardrail needs a budget, a credit budget, or at least one cap' }
  )

export const GuardrailEvaluateSchema = z.object({
  /** Evaluate one policy, or every enabled guardrail when omitted. */
  policyId: policyId.optional(),
  /**
   * Required for interactive callers, with no default: an omitted flag must
   * never select enforcement. `true` reports what would happen and unlinks
   * nothing; `false` enforces.
   */
  dryRun: z.boolean({ error: 'dryRun must be explicitly true or false' }),
})

/**
 * The scheduler's documented contract (`docs/payg-budget-guardrails.md`) posts
 * `{}` to enforce, so `dryRun` stays optional only for a caller that proved
 * itself with `PORTAL360_CRON_SECRET`. Only an explicit `true` previews.
 */
export const ScheduledGuardrailEvaluateSchema = GuardrailEvaluateSchema.extend({
  dryRun: z.boolean().optional(),
})

/** Largest explicit selection for one environment-limit request. */
export const MAX_SELECTED_LIMIT_ENVIRONMENTS = 100
/** Mirrors `MAX_ALL_ENVIRONMENTS` in `environmentOverageLimits.ts`. */
const MAX_ALL_LIMIT_ENVIRONMENTS = 300

/**
 * Set a per-environment Copilot Credit limit and pay-as-you-go overage rule
 * through the Power Platform API. `dryRun` has no default: an omitted flag must
 * never select a write. An apply must carry the signed `plan` returned by the
 * preview plus the exact change-target IDs it covers; the server writes only
 * those environments and only when the token matches the caller, tenant,
 * targets and settings, so a tenant that changed since the preview cannot
 * receive an unreviewed write.
 */
export const EnvironmentOverageLimitSchema = z
  .object({
    scope: z.discriminatedUnion('type', [
      z.object({
        type: z.literal('selected'),
        environmentIds: z
          .array(environmentId)
          .min(1, 'Select at least one environment')
          .max(MAX_SELECTED_LIMIT_ENVIRONMENTS, `Select at most ${MAX_SELECTED_LIMIT_ENVIRONMENTS} environments`)
          .refine((ids) => new Set(ids).size === ids.length, 'environmentIds must not contain duplicates'),
      }),
      z.object({ type: z.literal('all') }),
    ]),
    plan: z
      .object({
        token: z.string().min(1).max(2_000),
        environmentIds: z
          .array(environmentId)
          .min(1)
          .max(MAX_ALL_LIMIT_ENVIRONMENTS)
          .refine((ids) => new Set(ids).size === ids.length, 'environmentIds must not contain duplicates'),
      })
      .strict()
      .optional(),
    /** Omit to keep each environment's current allocation. */
    limitCredits: z.number().int().min(0).max(1_000_000_000).optional(),
    payGoOverage: z.boolean(),
    tenantPool: z.boolean(),
    alert: z.boolean(),
    dryRun: z.boolean({ error: 'dryRun must be explicitly true or false' }),
  })
  .strict()
  .refine((body) => body.dryRun || body.plan !== undefined, {
    message: 'Preview first, then apply with the plan the preview returned',
    path: ['plan'],
  })

/** Query parameters accepted when removing a guardrail. */
export const GuardrailDeleteQuerySchema = z.object({
  policyId,
})

/**
 * Toggle for the guardrails add-on itself. This is the tenant-wide install
 * gate, separate from an individual guardrail's `enabled` flag — see
 * `PaygGuardrailsAddonState` for why the two are not the same switch.
 */
export const AddonInstallSchema = z.object({
  installed: z.boolean(),
})

/**
 * Metadata accompanying a credit CSV upload. The file itself arrives as
 * multipart form data and is validated by the parser, not by Zod.
 */
export const CreditImportMetadataSchema = z.object({
  fileName: z.string().trim().max(300).optional(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
}).refine(value => value.periodEnd >= value.periodStart, {
  message: 'Report end date must be on or after its start date.', path: ['periodEnd'],
})

export type GuardrailUpsertInput = z.infer<typeof GuardrailUpsertSchema>
export type GuardrailEvaluateInput = z.infer<typeof GuardrailEvaluateSchema>
export type EnvironmentOverageLimitInput = z.infer<typeof EnvironmentOverageLimitSchema>
export type AddonInstallInput = z.infer<typeof AddonInstallSchema>
export type CreditImportMetadataInput = z.infer<typeof CreditImportMetadataSchema>
