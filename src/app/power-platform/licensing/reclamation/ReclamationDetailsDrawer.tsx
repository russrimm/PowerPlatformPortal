'use client'

import type { ReactNode } from 'react'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'

import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TIER_LABELS, FAMILY_LABELS } from '@/lib/power-platform/license-reclamation/sku-catalog'
import {
  FLAG_LABELS,
  POWER_AUTOMATE_ACTIVITY_TEXT,
  POWER_AUTOMATE_LICENSE_REPORT_DOC_URL,
  POWER_APPS_LICENSE_REPORT_DOC_URL,
  accountText,
  adminCenterUserUrl,
  confidenceLabel,
  entraGroupUrl,
  formatDays,
  powerAppsActivityText,
  signInText,
  statusLabel,
} from '@/lib/power-platform/license-reclamation/present'
import type { ReclamationRow } from '@/lib/power-platform/license-reclamation/types'

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="portal-btn portal-btn-secondary portal-btn-sm">
      {children}
      <ArrowTopRightOnSquareIcon className="size-4 shrink-0" aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(7rem,10rem)_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-[color:var(--portal-standard-muted)]">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

export interface ReclamationDetailsDrawerProps {
  row: ReclamationRow | null
  days: number
  onClose: () => void
}

/**
 * Read-only detail for one holder. It explains the verdict and says how to reclaim a license, but
 * offers no removal: a license assigned by a group is reclaimed by changing the group, and every
 * change belongs in Microsoft Entra or the Microsoft 365 admin center.
 */
export default function ReclamationDetailsDrawer({ row, days, onClose }: ReclamationDetailsDrawerProps) {
  return (
    <Dialog open={row !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement="right" className="max-w-2xl">
        {row ? (
          <>
            <DialogHeader>
              <DialogTitle className="[overflow-wrap:anywhere]">{row.displayName}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">{row.userPrincipalName}</DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-5">
              <section aria-labelledby="reclamation-drawer-verdict" className="space-y-2">
                <h3 id="reclamation-drawer-verdict" className="text-sm font-semibold">Verdict for the last {formatDays(days)}</h3>
                <p className="flex flex-wrap items-center gap-2">
                  <span className={`portal-badge ${row.candidate && row.confidence === 'high' ? 'portal-badge-danger' : row.status === 'active' ? 'portal-badge-success' : 'portal-badge-neutral'}`}>
                    {statusLabel(row.status)}
                  </span>
                  {row.candidate && <span className="portal-badge portal-badge-neutral portal-badge-plain">{confidenceLabel(row)} confidence</span>}
                </p>
                <p id="reclamation-drawer-reason" className="text-sm">{row.reason}</p>
              </section>

              <section aria-labelledby="reclamation-drawer-activity" className="space-y-1">
                <h3 id="reclamation-drawer-activity" className="text-sm font-semibold">Evidence</h3>
                <dl>
                  <Fact label="Power Apps launch">
                    {powerAppsActivityText(row)}
                    {row.daysSincePowerAppsActivity !== null && ` (${formatDays(row.daysSincePowerAppsActivity)} ago)`}
                  </Fact>
                  <Fact label="Power Automate runs">{POWER_AUTOMATE_ACTIVITY_TEXT}. No per-user source is available to the portal.</Fact>
                  <Fact label="Last sign-in (any app)">
                    {signInText(row)}
                    {row.daysSinceSignIn !== null && ` (${formatDays(row.daysSinceSignIn)} ago)`}
                  </Fact>
                  <Fact label="Account">{accountText(row)}{row.userType ? `, ${row.userType}` : ''}</Fact>
                  {row.flags.length > 0 && (
                    <Fact label="Flags">{row.flags.map((flag) => FLAG_LABELS[flag]).join(', ')}. Review before reclaiming.</Fact>
                  )}
                  {row.department && <Fact label="Department">{row.department}</Fact>}
                </dl>
              </section>

              <section aria-labelledby="reclamation-drawer-licenses" className="space-y-3">
                <h3 id="reclamation-drawer-licenses" className="text-sm font-semibold">Premium licenses</h3>
                <ul className="space-y-3">
                  {row.licenses.map((license) => (
                    <li key={license.skuId} className="rounded-lg border border-[color:var(--portal-standard-border)] p-3 text-sm">
                      <p className="font-medium">{license.productName}</p>
                      <dl className="mt-1">
                        <Fact label="Type">{TIER_LABELS[license.tier]}, {FAMILY_LABELS[license.family]}</Fact>
                        <Fact label="Assigned">
                          {license.source === 'direct' && 'Directly to the user'}
                          {license.source === 'group' && 'By a group'}
                          {license.source === 'direct-and-group' && 'Directly and by a group'}
                          {license.source === 'unknown' && 'Source not reported by Microsoft Graph'}
                        </Fact>
                        {license.state && license.state !== 'Active' && <Fact label="State">{license.state}. Review in Microsoft Entra.</Fact>}
                      </dl>
                      {license.groups.length > 0 && (
                        <div className="mt-2 space-y-2">
                          <p className="text-[color:var(--portal-standard-muted)]">
                            A group-assigned license is reclaimed by removing the user from the group (or the license from the group), not from the user&apos;s own license list.
                          </p>
                          <ul className="flex flex-wrap gap-2">
                            {license.groups.map((group) => (
                              <li key={group.id}>
                                <ExternalLink href={entraGroupUrl(group.id)}>{group.displayName ?? `Group ${group.id.slice(0, 8)}`}</ExternalLink>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>

              <section aria-labelledby="reclamation-drawer-next" className="space-y-2">
                <h3 id="reclamation-drawer-next" className="text-sm font-semibold">Next steps</h3>
                <p className="text-sm text-[color:var(--portal-standard-muted)]">
                  This report never changes a license. Confirm use with the owner, then change the assignment in the Microsoft 365 admin center or Microsoft Entra.
                </p>
                <div className="flex flex-wrap gap-2">
                  <ExternalLink href={adminCenterUserUrl(row.userId)}>Manage licenses in the Microsoft 365 admin center</ExternalLink>
                  <ExternalLink href={POWER_APPS_LICENSE_REPORT_DOC_URL}>Power Apps license report</ExternalLink>
                  <ExternalLink href={POWER_AUTOMATE_LICENSE_REPORT_DOC_URL}>Power Automate license report</ExternalLink>
                </div>
              </section>
            </DialogBody>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
