'use client'

import type { Bot } from '../types/botTypes'
import { formatCalendarDate } from '@/lib/time'
import {
  translateAuthMode,
  translateAuthTrigger,
  translateAccessControl,
  translateRuntimeProvider,
  translateBotStatusCode,
  translateLanguage,
} from '../utils/botParsers'

interface BotInfoPanelProps {
  bot: Bot
}

function formatDate(iso: string | undefined | null) {
  return formatCalendarDate(iso)
}

function statusCodeBadgeClass(code: number | undefined): string {
  switch (code) {
    case 1: return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
    case 2: return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
    case 3: return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
    case 4: return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
    case 5: return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
    default: return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
  }
}

function accessControlBadgeClass(policy: number | undefined): string {
  // 0=Any or 3=Any(multi-tenant) → broad access, amber
  if (policy === 0 || policy === 3) return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  // 1=Copilot readers or 2=Group membership → restricted, green
  if (policy === 1 || policy === 2) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

function authModeBadgeClass(mode: number | undefined): string {
  if (mode === 1) return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)' // None
  if (mode === 2 || mode === 3 || mode === 4) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

type FieldRowProps = { label: string; children: React.ReactNode; wide?: boolean }
function FieldRow({ label, children, wide }: FieldRowProps) {
  return (
    <div className={wide ? 'col-span-1 md:col-span-2 lg:col-span-3' : ''}>
      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">{label}</dt>
      <dd className="text-sm text-(--portal-standard-text)">{children}</dd>
    </div>
  )
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${className}`}>
      {children}
    </span>
  )
}

export default function BotInfoPanel({ bot: b }: BotInfoPanelProps) {
  const langLabel = b['language@OData.Community.Display.V1.FormattedValue'] || translateLanguage(b.language)

  return (
    <dl className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">

      {/* Ownership */}
      {(b.publishedby?.fullname || b['_publishedby_value@OData.Community.Display.V1.FormattedValue']) && (
        <FieldRow label="Published By" wide>
          {b.publishedby?.fullname || b['_publishedby_value@OData.Community.Display.V1.FormattedValue']}
        </FieldRow>
      )}

      {/* Lifecycle */}
      {b.statuscode !== undefined && (
        <FieldRow label="Provisioning Status">
          <Badge className={statusCodeBadgeClass(b.statuscode)}>
            {b['statuscode@OData.Community.Display.V1.FormattedValue'] || translateBotStatusCode(b.statuscode)}
          </Badge>
        </FieldRow>
      )}
      {b.createdon && (
        <FieldRow label="Created">{formatDate(b.createdon)}</FieldRow>
      )}
      {b.modifiedon && (
        <FieldRow label="Last Modified">{formatDate(b.modifiedon)}</FieldRow>
      )}

      {/* Runtime */}
      {b.runtimeprovider !== undefined && (
        <FieldRow label="Runtime">
          <Badge className={b.runtimeprovider === 1
            ? 'bg-portal-accent-violet-bg text-portal-accent-violet-fg'
            : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
          }>
            {b['runtimeprovider@OData.Community.Display.V1.FormattedValue'] || translateRuntimeProvider(b.runtimeprovider)}
          </Badge>
        </FieldRow>
      )}

      {/* Language */}
      {b.language !== undefined && (
        <FieldRow label="Language">{langLabel || String(b.language)}</FieldRow>
      )}

      {/* Managed */}
      {b.ismanaged !== undefined && (
        <FieldRow label="Solution Type">
          <Badge className={b.ismanaged
            ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
            : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
          }>
            {b.ismanaged ? 'Managed' : 'Unmanaged'}
          </Badge>
        </FieldRow>
      )}

      {/* Authentication */}
      {b.authenticationmode !== undefined && (
        <FieldRow label="Auth Mode">
          <Badge className={authModeBadgeClass(b.authenticationmode)}>
            {b['authenticationmode@OData.Community.Display.V1.FormattedValue'] || translateAuthMode(b.authenticationmode)}
          </Badge>
        </FieldRow>
      )}
      {b.authenticationtrigger !== undefined && (
        <FieldRow label="Auth Trigger">
          {b['authenticationtrigger@OData.Community.Display.V1.FormattedValue'] || translateAuthTrigger(b.authenticationtrigger)}
        </FieldRow>
      )}

      {/* Access control */}
      {b.accesscontrolpolicy !== undefined && (
        <FieldRow label="Access Control">
          <Badge className={accessControlBadgeClass(b.accesscontrolpolicy)}>
            {b['accesscontrolpolicy@OData.Community.Display.V1.FormattedValue'] || translateAccessControl(b.accesscontrolpolicy)}
          </Badge>
        </FieldRow>
      )}
      {b.authorizedsecuritygroupids && (
        <FieldRow label="Authorized Groups" wide>
          <span className="font-mono text-xs break-all">{b.authorizedsecuritygroupids}</span>
        </FieldRow>
      )}

      {/* Template */}
      {b.template && (
        <FieldRow label="Template">{b.template}</FieldRow>
      )}
    </dl>
  )
}

