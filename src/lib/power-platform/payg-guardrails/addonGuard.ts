import 'server-only'

import { NextResponse } from 'next/server'

import { getAddonState } from './store'

/**
 * Shared gate for the guardrails add-on's write and enforcement paths.
 *
 * The pay-as-you-go guardrails capability is an optional add-on, not a core
 * Portal 360 feature: a fresh deployment ships with it fully wired but
 * dormant, and no guardrail can be created, evaluated, or enforced for a
 * tenant until an admin installs it from the add-on's own control (see
 * `payg-guardrails/addon/route.ts`). This keeps that gate in one place so
 * every enforcement-capable route checks the same switch the same way.
 */
export const ADDON_NOT_INSTALLED_MESSAGE =
  'The pay-as-you-go guardrails add-on is not installed for this tenant. Install it from the Pay-as-you-go Guardrails page before configuring or evaluating a guardrail.'

/**
 * Returns a 404 response when the add-on is not installed for the tenant, or
 * `null` when the caller may proceed. `404` rather than `403`: the resource
 * — an armed guardrail — does not exist for a tenant that never opted in,
 * which is a more accurate status than "you lack permission."
 */
export async function requireAddonInstalled(tenantId: string): Promise<NextResponse | null> {
  const state = await getAddonState(tenantId)
  if (state.installed) return null

  return NextResponse.json(
    { error: 'not_installed', message: ADDON_NOT_INSTALLED_MESSAGE },
    { status: 404 }
  )
}
