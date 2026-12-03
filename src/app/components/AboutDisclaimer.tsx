'use client'

import type { RefObject } from 'react'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PORTAL_README_URL, PORTAL_SECURITY_URL, portalDocUrl } from '@/lib/portalRepo'

/** One sentence each, so the sign-in footer and the About dialog never drift apart. */
export const DISCLAIMER_SUMMARY =
  'Unofficial community project. Not affiliated with, endorsed by, or supported by Microsoft. ' +
  'Provided as is under the MIT license, with no warranty. It uses your own delegated Microsoft permissions.'

const LINK_CLASS =
  'underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--portal-control-focus)]'

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

/** Short notice for the signed-out sign-in page. */
export function DisclaimerNotice({ className }: { className?: string }) {
  return (
    <p className={className} data-testid="disclaimer-notice">
      {DISCLAIMER_SUMMARY}{' '}
      <ExternalLink href={PORTAL_README_URL}>README</ExternalLink>
      {' · '}
      <ExternalLink href={PORTAL_SECURITY_URL}>Security policy</ExternalLink>
    </p>
  )
}

/** Body of the About dialog; rendered on its own in tests because dialogs render in a portal. */
export function AboutContent() {
  return (
    <div className="space-y-3 text-sm text-(--portal-standard-text)">
      <p>
        Power Platform &amp; Copilot Studio Portal is an unofficial community project. It is not affiliated with,
        endorsed by, or supported by Microsoft.
      </p>
      <p>
        Microsoft, Azure, Power Platform, Copilot Studio, Dataverse, Entra, and related names and logos are trademarks of
        their owners. They appear only to identify the products this portal works with.
      </p>
      <p>
        The software is provided as is under the MIT license, with no warranty and no support commitment.
      </p>
      <p>
        Requests to Microsoft services use your own delegated permissions. An administrator can configure an application
        identity for specific optional features; the security documentation lists what each one does.
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li><ExternalLink href={PORTAL_README_URL}>README</ExternalLink></li>
        <li><ExternalLink href={PORTAL_SECURITY_URL}>Security policy</ExternalLink></li>
        <li><ExternalLink href={portalDocUrl('SECURITY-AND-DATA.md')}>Security model and data handling</ExternalLink></li>
        <li><ExternalLink href={portalDocUrl('ASSETS-AND-TRADEMARKS.md')}>Assets and trademarks</ExternalLink></li>
      </ul>
    </div>
  )
}

interface AboutDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where focus goes on close; the opening control may be inside a collapsed menu. */
  returnFocusRef?: RefObject<HTMLElement | null>
}

export function AboutDialog({ open, onOpenChange, returnFocusRef }: AboutDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        onCloseAutoFocus={event => {
          if (returnFocusRef?.current) {
            event.preventDefault()
            returnFocusRef.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>About and disclaimer</DialogTitle>
          <DialogDescription>Unofficial community project, provided as is.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <AboutContent />
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
