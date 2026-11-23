import { signIn, signOut } from 'next-auth/react'

/**
 * Client-side helpers for triggering server logout endpoints via POST.
 * Browser code MUST never call these endpoints with a GET — state-changing
 * GETs are CSRF-able with <img src> / <link rel=prefetch>, which allowed any
 * attacker page to force-log-out any user.
 */

export interface ForceSignoutOptions {
  /** Path to return to once the user has re-authenticated (default '/'). */
  callbackUrl?: string
  /** When true, skips the sign-in redirect entirely — the caller manages its own navigation. */
  skipRedirect?: boolean
}

type RecoveryWindow = Window & {
  __portalAuthRecovery__?: Promise<void>
  __portalAuthRedirecting__?: boolean
}

/**
 * True on the sign-in screen that reports a failed recovery or sign-in
 * (`/?error=…`). The stale session behind that failure usually survives, so a
 * 401 there would start another attempt and reload the page in a loop. The
 * screen's own sign-in button is the retry.
 */
function isShowingSignInError(): boolean {
  const { pathname, search } = window.location
  return pathname === '/' && typeof search === 'string' && new URLSearchParams(search).has('error')
}

/**
 * POSTs to /api/auth/force-signout to clear the stale session cookie, then
 * immediately re-initiates an interactive Entra ID sign-in with `callbackUrl`
 * as the return destination. This is the recovery flow for a broken or
 * expired session (TokensLostError, RefreshAccessTokenError, a bare 401 from
 * any API route, etc.) — the force-signout route validates Origin
 * server-side rather than relying on the CSRF cookie (which may itself be
 * corrupted at this point).
 *
 * IMPORTANT: this deliberately does NOT `window.location.href = callbackUrl`.
 * Landing back on `callbackUrl` while still unauthenticated just re-fires the
 * same failing request on that page, which clears cookies again and
 * redirects again — an infinite reload loop that surfaces as the page
 * getting stuck reloading and flashing "unauthorized". Routing straight
 * through `signIn()` (which itself uses Microsoft's existing SSO session
 * when available, so this is often silent) guarantees the user is
 * authenticated again before the browser ever revisits `callbackUrl`.
 *
 * All automatic recovery callers share one operation per document. Keep it
 * latched until navigation, not just until signIn resolves: late 401s must not
 * delete the CSRF/PKCE cookies that the first attempt just created.
 */
export function forceSignout(options: ForceSignoutOptions = {}): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Session recovery requires a browser.'))
  }
  const recoveryWindow = window as RecoveryWindow
  if (recoveryWindow.__portalAuthRecovery__) return recoveryWindow.__portalAuthRecovery__

  const { callbackUrl = '/', skipRedirect = false } = options
  // Cleanup-only callers are explicit sign-outs and still run on this screen.
  if (!skipRedirect && isShowingSignInError()) return Promise.resolve()
  recoveryWindow.__portalAuthRedirecting__ = true
  recoveryWindow.__portalAuthRecovery__ = Promise.resolve().then(async () => {
    try {
      const response = await fetch('/api/auth/force-signout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
      })
      if (!response.ok) throw new Error('Session cleanup failed.')
      if (skipRedirect) return

      const result = await signIn('azure-ad', { callbackUrl, redirect: false })
      if (result?.error === 'MissingCSRF') {
        console.warn('[Auth Recovery] Sign-in cookie validation failed; manual retry required.')
        window.location.replace('/?error=MissingCSRF')
        return
      }
      if (!result?.ok || result.error || !result.url) {
        throw new Error('Unable to start sign-in.')
      }
      // Do not leave the expired document (and its latched recovery) in back history.
      window.location.replace(result.url)
    } catch {
      console.error('[Auth Recovery] Unable to recover the session; sign in again.')
      if (skipRedirect) throw new Error('Unable to clear your session. Please try again.')
      // Do not start OAuth after failed cleanup or keep retrying in the background.
      window.location.replace('/?error=SessionRecovery')
    } finally {
      if (skipRedirect) {
        delete recoveryWindow.__portalAuthRecovery__
        recoveryWindow.__portalAuthRedirecting__ = false
      }
    }
  })
  return recoveryWindow.__portalAuthRecovery__
}

/**
 * Starts an interactive sign-in that always shows the Entra account picker.
 *
 * A plain `signIn()` reuses Microsoft's existing SSO session, so a user who is
 * already signed in to Entra in this browser is silently re-authenticated as
 * that same account with no way to choose a different one. `prompt=select_account`
 * forces the picker so another work or school account can be selected.
 */
export async function signInWithAccountPicker(callbackUrl = '/'): Promise<void> {
  await signIn('azure-ad', { callbackUrl }, { prompt: 'select_account' })
}

/**
 * Signs the user out of the portal AND of Entra ID (federated / single sign-out).
 *
 * `signOut()` on its own only drops the portal session cookie. The Entra SSO
 * session at login.microsoftonline.com is untouched, so the next sign-in
 * silently restores the exact same account — the user appears unable to switch
 * accounts no matter how many times they sign out.
 *
 * This clears portal state first (server-side token store + auth cookies via
 * `/api/auth/force-signout`, then Auth.js client state) and finally navigates to
 * the Entra end-session endpoint, which terminates the upstream session and
 * returns to the portal.
 *
 * SIDE EFFECT: this ends the browser's Microsoft session for every Entra app,
 * not just Portal 360°.
 */
export async function federatedSignOut(): Promise<void> {
  let logoutUrl: string | undefined

  try {
    const response = await fetch('/api/auth/force-signout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
    })
    if (response.ok) {
      const body = await response.json()
      if (typeof body?.logoutUrl === 'string') logoutUrl = body.logoutUrl
    }
  } catch {
    // best effort — fall back to a local-only sign-out below
  }

  // Clear Auth.js client state without navigating; the redirect below does that.
  try {
    await signOut({ redirect: false })
  } catch {
    // best effort — proceed with navigation below
  }

  if (typeof window === 'undefined') return
  const destination = logoutUrl || '/'
  if (!logoutUrl && window.location.pathname === '/') {
    window.location.reload()
  } else {
    window.location.href = destination
  }
}
