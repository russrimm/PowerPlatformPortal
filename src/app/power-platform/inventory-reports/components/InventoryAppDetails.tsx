'use client'

import type { RefObject } from 'react'
import Link from 'next/link'
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { inventoryAppName, inventoryAppPlayUrl, inventoryQuarantineState } from '@/lib/power-platform/inventoryApp'
import { classifyPowerApp, describePowerAppType } from '@/lib/power-platform/powerAppKinds'
import { GUID_RE } from '@/lib/validators'
import { formatCalendarDate, isDateOnlyValue, parseDateValue } from '@/lib/time'

interface InventoryAppDetailsProps {
  row: Record<string, unknown> | null
  reportId: string
  environmentName?: string
  onClose: () => void
  returnFocusRef: RefObject<HTMLButtonElement | null>
}

function text(value: unknown): string {
  return typeof value === 'string' && value ? value : 'Not reported'
}

function date(value: unknown): string {
  if (typeof value !== 'string' || !value) return 'Not reported'
  const parsed = parseDateValue(value)
  if (!parsed) return value
  if (isDateOnlyValue(value)) return formatCalendarDate(value)
  return parsed.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
}

export default function InventoryAppDetails({
  row, reportId, environmentName, onClose, returnFocusRef,
}: InventoryAppDetailsProps) {
  const classification = row
    ? classifyPowerApp(
      reportId === 'code-apps' ? 'microsoft.powerapps/codeapps'
        : reportId === 'app-builder-apps' ? 'microsoft.powerapps/apps' : row.resourceType,
      row.subType,
    )
    : null
  const appBuilder = classification?.kind === 'app-builder'
  const managed = classification?.kind === 'managed'
  const playUrl = row ? inventoryAppPlayUrl(reportId, row) : null
  const quarantined = inventoryQuarantineState(row?.isQuarantined)
  const environmentGuid = typeof row?.environmentId === 'string' ? row.environmentId : ''
  // Cross-link into the per-environment list so every kind has a detail destination, even without a launch link.
  const appsListHref = reportId === 'power-apps' && classification && GUID_RE.test(environmentGuid.replace(/^Default-/i, ''))
    ? `/power-platform/apps?environmentId=${encodeURIComponent(environmentGuid)}&filter=${classification.kind}`
    : null
  const fields = row && classification ? [
    ['App type', describePowerAppType(classification)],
    ['Resource type', classification.rawType || 'Not reported'],
    ['Subtype', text(row.subType)],
    ['App ID', text(row.appId)],
    ['Tenant ID', text(row.tenantId)],
    ['Environment', environmentName || text(row.environmentName ?? row.environmentId)],
    ['Environment ID', text(row.environmentId)],
    ['Owner', text(row.ownerName)],
    ['Owner ID', text(row.ownerGuid)],
    ['Region', text(row.location)],
    ['Created', date(row.createdAt)],
    ['Last modified', date(row.lastModifiedAt)],
    ['Last used', date(row.lastUsed)],
    ['Quarantined', quarantined === null ? 'Not reported' : quarantined ? 'Yes' : 'No'],
  ] : []

  return (
    <Dialog open={row !== null} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        size="lg"
        onCloseAutoFocus={event => {
          if (returnFocusRef.current?.isConnected) {
            event.preventDefault()
            returnFocusRef.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-words">{row ? inventoryAppName(row) : 'App details'}</DialogTitle>
          <DialogDescription>
            Inventory app details. This is the returned report snapshot, not a live app status check.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="min-w-0 space-y-4">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {fields.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="portal-standard-muted text-sm">{label}</dt>
                <dd className="break-words text-sm font-medium [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
          {quarantined === true && (
            <p className="portal-standard-status portal-standard-status-warning">
              This app is quarantined. Users cannot run it until it is unquarantined.
            </p>
          )}
          {appBuilder ? (
            <p className="portal-standard-muted text-sm">
              Inventory does not provide an App Builder play or share link. Open Microsoft 365 Copilot,
              select App Builder, find this app, and select Play. If you are not the maker, ask the
              owner for its share link. Inventory access does not grant access to the app or its data.
            </p>
          ) : managed ? (
            <p className="portal-standard-muted text-sm">
              Inventory does not provide a play link for managed apps, which run in Microsoft Copilot managed
              runtime. Review their owner, usage, and health in the Microsoft 365 admin center under
              Apps, All apps. Inventory access does not grant access to the app or its data.{' '}
              <a className="underline" href="https://learn.microsoft.com/microsoft-365/admin/manage/apps/inventory"
                target="_blank" rel="noopener noreferrer">
                Learn more<span className="sr-only"> about the All apps page (opens in a new tab)</span>
              </a>
            </p>
          ) : classification && classification.kind !== 'code' ? (
            <p className="portal-standard-muted text-sm">
              Inventory does not provide a launch link for this app type. Use the environment&apos;s Power Apps
              list to review it. Inventory access does not grant access to the app or its data.
            </p>
          ) : !playUrl && quarantined !== true ? (
            <p className="portal-standard-muted text-sm">
              A Play link cannot be created because the app or environment ID is missing or invalid,
              or the reported tenant ID is invalid.
            </p>
          ) : playUrl ? (
            <p className="portal-standard-muted text-sm">
              Power Apps opens in a new tab and checks your access. Inventory visibility does not grant app access.
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          {appsListHref && (
            <Link className="portal-btn portal-btn-secondary" href={appsListHref}>
              Open in the environment&apos;s Power Apps list
            </Link>
          )}
          {appBuilder && (
            <a className="portal-btn portal-btn-secondary" href="https://m365.cloud.microsoft/"
              target="_blank" rel="noopener noreferrer">
              Open Microsoft 365 Copilot <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
          {playUrl && (
            <a className="portal-btn portal-btn-primary" href={playUrl}
              target="_blank" rel="noopener noreferrer">
              Play app <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
