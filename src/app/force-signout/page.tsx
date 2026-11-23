'use client'

import { useEffect, useState } from 'react'
import { signOut } from 'next-auth/react'
import { forceSignout } from '@/lib/authClient'

export default function ForceSignoutPage() {
  const [status, setStatus] = useState('Signing out...')

  useEffect(() => {
    const forceSignOut = async () => {
      try {
        setStatus('Clearing session and signing out...')

        // Clear sessionStorage to prevent any redirect loops
        sessionStorage.clear()

        // Clear localStorage too (just in case)
        localStorage.clear()

        // First clear via API (POST — GET is rejected as 405)
        await forceSignout({ skipRedirect: true })
        
        // Wait a moment for the cookies to be cleared
        await new Promise(resolve => setTimeout(resolve, 500))
        
        // Then use NextAuth's signOut with redirect to ensure full logout
        setStatus('Redirecting to sign in...')
        
        // Use NextAuth signOut - this should redirect to home page which shows LoginScreen
        await signOut({ 
          callbackUrl: '/',
          redirect: true 
        })
      } catch (error) {
        setStatus('Error: ' + (error instanceof Error ? error.message : 'Unknown error'))
      }
    }
    
    forceSignOut()
  }, [])

  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="portal-card border rounded-xl p-8 max-w-md w-full">
        <h1 className="text-2xl font-bold mb-4">Force Sign Out</h1>
        <p className="text-gray-600 dark:text-gray-400">{status}</p>
        <div className="mt-6 animate-pulse">
          <div className="h-2 bg-gray-300 dark:bg-gray-700 rounded"></div>
        </div>
      </div>
    </div>
  )
}
