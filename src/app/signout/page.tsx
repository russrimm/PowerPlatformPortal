'use client'

import { federatedSignOut } from '@/lib/authClient'
import { useState } from 'react'

export default function SignOutPage() {
  const [isSigningOut, setIsSigningOut] = useState(false)

  const handleSignOut = async () => {
    setIsSigningOut(true)
    await federatedSignOut()
  }

  return (
    <div className="portal-surface relative flex h-full items-center justify-center overflow-hidden">
      <div className="pointer-events-none absolute -top-24 left-1/2 h-72 w-72 -translate-x-1/2 rounded-full bg-gradient-to-br from-portal-accent-cyan-bg to-emerald-300/10 blur-3xl dark:to-emerald-500/5" />
      <div className="pointer-events-none absolute bottom-0 right-1/2 h-80 w-80 translate-x-1/2 rounded-full bg-gradient-to-tr from-amber-200/40 to-sky-200/10 blur-3xl dark:from-amber-400/10 dark:to-sky-500/5" />
      <div className="portal-auth-card relative mx-4 w-full max-w-md rounded-3xl border px-8 py-12 ring-1 ring-black/5 transition-transform duration-300 ease-out hover:-translate-y-1 dark:ring-slate-200/15">
        <h1 className="mb-4 bg-gradient-to-r from-slate-900 via-slate-700 to-slate-500 bg-clip-text text-center text-4xl font-semibold tracking-tight text-transparent dark:from-white dark:via-slate-200 dark:to-slate-400">
          Sign Out
        </h1>
        <p className="mb-8 text-center text-sm text-slate-600 dark:text-slate-400">
          Are you sure you want to sign out?
        </p>
        <button
          onClick={handleSignOut}
          disabled={isSigningOut}
          className="w-full rounded-xl bg-gradient-to-r from-red-600 to-rose-500 px-4 py-3 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_18px_35px_-15px_rgba(225,29,72,0.8)] ring-1 ring-white/20 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_26px_45px_-18px_rgba(225,29,72,0.85)] active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:transform-none"
        >
          {isSigningOut ? 'Signing out...' : 'Sign Out'}
        </button>
      </div>
    </div>
  )
}
