'use client'

import { useEffect, useRef } from 'react'
import { useSession } from 'next-auth/react'
import { usePathname } from 'next/navigation'
import { forceSignout } from '@/lib/authClient'
import { resetAuthRedirectFlag } from '@/lib/apiClient'

/**
 * SessionMonitor - Automatically handles session expiration and token refresh failures
 * 
 * When the session becomes null or invalid (token refresh failed), this component
 * automatically signs out to clear stale sessions and redirects to sign in.
 * 
 * This prevents the need for users to manually sign out and back in when tokens expire
 * or are missing from the store (e.g., after dev server restart).
 */
export default function SessionMonitor() {
  const { data: session, status } = useSession()
  const pathname = usePathname()
  const redirectingRef = useRef(false)

  useEffect(() => {
    if (status === 'loading') return
    if (status === 'authenticated' && !session?.error) {
      resetAuthRedirectFlag()
    }

    // Recovery and explicit sign-out pages own their next action.
    if (pathname?.startsWith('/api/auth') || pathname === '/force-signout') return

    // If session has a fatal error (e.g. TokensLostError after dev server restart),
    // clear the broken session cookie so the user can sign in fresh.
    // Skip home/signout: page.tsx already shows LoginScreen when session.error is set,
    // so the user can sign in manually without triggering another force-signout loop.
    const hasSessionError =
      session?.error === 'TokensLostError' || session?.error === 'RefreshAccessTokenError'
    if (hasSessionError && !redirectingRef.current && pathname !== '/' && pathname !== '/signout') {
      redirectingRef.current = true
      if (process.env.NODE_ENV === 'development')
        console.log('[SessionMonitor] Session has error on protected page, clearing broken session')
      void forceSignout({ callbackUrl: window.location.pathname + window.location.search })
      return
    }

    // Skip home page and signout page for the unauthenticated redirect to avoid loops:
    // - home (/): already shows LoginScreen when unauthenticated
    // - signout (/signout): user is in the process of signing out
    if (pathname === '/' || pathname === '/signout') return

    // Only trigger on clear unauthenticated state (not during transitions)
    // This prevents triggering while session is being validated or during network errors
    if (status === 'unauthenticated' && !redirectingRef.current) {
      // Wait a moment to ensure this isn't a transient network error
      // If the session is truly invalid, status will remain 'unauthenticated'
      const timeoutId = setTimeout(() => {
        if (status === 'unauthenticated') {
          redirectingRef.current = true
          if (process.env.NODE_ENV === 'development')
            console.log('[SessionMonitor] User is unauthenticated after delay - redirecting to sign in')

          void forceSignout({ callbackUrl: window.location.pathname + window.location.search })
        }
      }, 2000) // 2 second delay to avoid triggering on network blips

      return () => clearTimeout(timeoutId)
    }
  }, [session, status, pathname])

  // This component doesn't render anything
  return null
}
