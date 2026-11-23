'use server'

import { signIn, signOut } from '@/lib/auth'
import { clearActiveTenantCookie } from '@/lib/dal/tenant-context'

/**
 * Server-side sign-in entry point for the login screen.
 *
 * PERFORMANCE — why this exists rather than calling `signIn()` from the browser:
 * `signIn()` from `next-auth/react` is not a single navigation. It performs three
 * sequential same-origin round trips before the browser ever leaves for Entra:
 *
 *   1. GET  /api/auth/providers        (fetch the provider list)
 *   2. GET  /api/auth/csrf             (mint a CSRF token)
 *   3. POST /api/auth/signin/azure-ad  (returns the Entra URL as JSON)
 *
 * Only then does it assign `window.location.href`. Every one of those requests
 * runs the Auth.js handler, which decodes the session cookie and hits the
 * server-side token store. On a warm local dev server that is noticeable; behind
 * App Service with Redis it is seconds of a spinner that looks frozen.
 *
 * Auth.js v5's server-side `signIn()` invokes the same logic in-process with
 * `skipCSRFCheck` and issues the redirect directly, so the browser makes exactly
 * one request and is handed straight to Entra. Next.js protects Server Actions
 * with its own Origin check plus `experimental.serverActions.allowedOrigins`, so
 * dropping the Auth.js CSRF token here does not weaken the flow.
 *
 * AUTH EXEMPTION: this action deliberately does not verify a session — it is the
 * code path that establishes one, the same reason `/api/auth/**` is exempt from
 * the mandatory route-authentication rule. It accepts no free-form input: the
 * only fields read are matched against a fixed allow-list below, and nothing
 * from the request reaches an upstream call.
 */

/** Entra `prompt` values the login screen is allowed to request. */
const ALLOWED_PROMPTS = new Set(['select_account'])

export async function startEntraSignIn(formData: FormData): Promise<void> {
  const rawPrompt = formData.get('prompt')
  const prompt =
    typeof rawPrompt === 'string' && ALLOWED_PROMPTS.has(rawPrompt) ? rawPrompt : undefined

  // The login screen sets this when the existing session is broken (token store
  // wiped, refresh failed). Clearing it first stops the stale cookie from being
  // re-presented on the callback.
  if (formData.get('reauth') === '1') {
    try {
      await signOut({ redirect: false })
    } catch (error) {
      // Best effort — a failed cleanup must not block re-authentication.
      console.error('[auth][sign-in-action] Failed to clear stale session', error)
    }
  }

  // Throws NEXT_REDIRECT, which Next.js turns into the navigation to Entra.
  await clearActiveTenantCookie()
  await signIn('azure-ad', { redirectTo: '/' }, { prompt: prompt ?? 'select_account' })
}
