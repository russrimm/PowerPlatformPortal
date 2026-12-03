'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRightOnRectangleIcon, ChevronDownIcon, InformationCircleIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import { federatedSignOut } from '@/lib/authClient'
import { AboutDialog } from './AboutDisclaimer'

interface AccountMenuProps {
  userName: string
  email?: string | null
  photoUrl: string | null
}

/**
 * Single home for account actions (profile, sign out) at every viewport width.
 * Uses the disclosure pattern rather than an ARIA menu: the panel holds an
 * ordinary link and button, so Tab order and screen-reader browsing just work.
 */
export default function AccountMenu({ userName, email, photoUrl }: AccountMenuProps) {
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const panelId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const initials = userName.charAt(0).toUpperCase()

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  return (
    <div
      ref={containerRef}
      className="relative"
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation()
          setOpen(false)
          triggerRef.current?.focus()
        }
      }}
      onBlur={event => {
        if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) {
          setOpen(false)
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Account: ${userName}`}
        className="portal-nav-link min-h-10 gap-2 px-1.5"
      >
        <span className="w-8 h-8 rounded-full shrink-0 ring-1 ring-gray-300 dark:ring-slate-600 overflow-hidden bg-gray-200 dark:bg-slate-700 flex items-center justify-center">
          {photoUrl ? (
            // data:/blob: sources are served as-is; next/image skips optimization for them.
            <Image src={photoUrl} alt="" width={32} height={32} unoptimized className="w-full h-full object-cover" />
          ) : (
            <span className="text-xs portal-standard-muted" aria-hidden="true">{initials}</span>
          )}
        </span>
        <span className="hidden xl:block max-w-[10rem] text-sm font-medium [overflow-wrap:anywhere]">{userName}</span>
        <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="portal-nav-shell absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border p-2 shadow-xl"
      >
        <div className="border-b portal-nav-header px-2 pb-2 mb-1">
          <p className="text-sm font-semibold [overflow-wrap:anywhere]">{userName}</p>
          {email && email !== userName ? <p className="portal-nav-muted text-xs [overflow-wrap:anywhere]">{email}</p> : null}
        </div>
        <Link href="/profile" prefetch={false} className="portal-nav-link text-sm" onClick={() => setOpen(false)}>
          <UserCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> Your profile
        </Link>
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            setAboutOpen(true)
          }}
          className="portal-nav-link w-full text-left text-sm"
        >
          <InformationCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> About and disclaimer
        </button>
        <button
          type="button"
          disabled={signingOut}
          onClick={async () => {
            setSigningOut(true)
            try {
              await federatedSignOut()
            } catch {
              setSigningOut(false)
            }
          }}
          className="portal-nav-link w-full text-left text-sm"
        >
          <ArrowRightOnRectangleIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} returnFocusRef={triggerRef} />
    </div>
  )
}
