'use client'

import React, { useState } from 'react'
import { CheckCircleIcon, ShieldExclamationIcon, ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/outline'

interface AuditingSettingsSectionProps {
  orgData: Record<string, unknown> | null | undefined
}

// ─── Read-only toggle switch ──────────────────────────────────────────────────
function AuditToggle({ value, critical }: { value: boolean; critical?: boolean }) {
  const on = value === true
  return (
    <div className="flex items-center gap-2 shrink-0">
      <span className={`text-xs font-medium ${on ? 'text-(--portal-standard-success-text)' : critical ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-warning-text)'}`}>
        {on ? 'On' : 'Off'}
      </span>
      <div
        role="switch"
        aria-checked={on}
        aria-label={on ? 'Enabled' : 'Disabled'}
        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${on ? 'bg-(--portal-standard-action)' : 'bg-(--portal-standard-border)/50'}`}
      >
        <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
      </div>
    </div>
  )
}

// ─── Retention period display ─────────────────────────────────────────────────
function RetentionDisplay({ value }: { value: unknown }) {
  if (value === undefined || value === null) return <span className="text-xs text-(--portal-standard-muted)">Not set</span>
  const n = typeof value === 'number' ? value : Number(value)
  if (n === -1) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-portal-accent-purple-bg text-portal-accent-purple-fg border border-portal-accent-purple-border">
          Forever (unlimited)
        </span>
        <span className="text-xs text-(--portal-standard-muted) font-mono">auditretentionperiodv2 = -1</span>
      </div>
    )
  }
  const isStandard90 = n === 90
  return (
    <div className="flex flex-col items-end gap-1">
      <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border ${
        isStandard90
          ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) border-(--portal-standard-info-text)/30'
          : 'bg-(--portal-standard-surface) text-(--portal-standard-text) border-(--portal-standard-border)'
      }`}>
        {n} {n === 1 ? 'day' : 'days'}
        {isStandard90 && ' (standard)'}
      </span>
      <span className="text-xs text-(--portal-standard-muted) font-mono">auditretentionperiodv2 = {n}</span>
    </div>
  )
}

// ─── Audit interval display ───────────────────────────────────────────────────
function IntervalDisplay({ value }: { value: unknown }) {
  if (value === undefined || value === null) return <span className="text-xs text-(--portal-standard-muted)">Not set</span>
  const n = typeof value === 'number' ? value : Number(value)
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-(--portal-standard-surface) text-(--portal-standard-text) border border-(--portal-standard-border)">
      Every {n} {n === 1 ? 'hour' : 'hours'}
    </span>
  )
}

// ─── AuditSettings JSON expander ──────────────────────────────────────────────
function AuditSettingsDisplay({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false)
  if (value === undefined || value === null) return <span className="text-xs text-(--portal-standard-muted)">Not set</span>

  let parsed: Record<string, unknown> | null = null
  try {
    parsed = typeof value === 'string' ? JSON.parse(value) : (typeof value === 'object' ? value as Record<string, unknown> : null)
  } catch { /* keep null */ }

  if (!parsed) {
    return <span className="text-xs font-mono text-(--portal-standard-muted) break-all">{String(value)}</span>
  }

  const LABELS: Record<string, string> = {
    StoreLabelNameforPicklistAudits: 'Store label name for picklist audits',
    IsSqlAuditWriteDisabled:        'Disable SQL audit writes (NoSQL mode)',
    ApplyRetentionToExistingLogs:   'Apply retention to existing logs',
  }

  const entries = Object.entries(parsed)

  return (
    <div className="w-full">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-1 text-xs text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text)"
      >
        {open ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
        {open ? 'Hide' : 'Show'} {entries.length} setting{entries.length !== 1 ? 's' : ''}
      </button>
      {open && (
        <div className="mt-2 rounded-lg border border-(--portal-standard-border) overflow-hidden">
          {entries.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between px-3 py-2 border-b border-(--portal-standard-border) last:border-0 text-xs">
              <span className="text-(--portal-standard-muted)">{LABELS[k] ?? k}</span>
              {typeof v === 'boolean' ? (
                <AuditToggle value={v} />
              ) : (
                <span className="font-mono text-(--portal-standard-text)">{String(v)}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Field config ─────────────────────────────────────────────────────────────
interface AuditField {
  key: string
  label: string
  description: string
  critical?: boolean
  type: 'bool' | 'retention' | 'interval' | 'auditsettings'
}

const AUDIT_FIELDS: AuditField[] = [
  { key: 'isauditenabled',                   label: 'Turn on auditing',                   description: 'Master switch — enables Dataverse audit logging for this environment',             critical: true, type: 'bool' },
  { key: 'isuseraccessauditenabled',          label: 'User sign-ins',                      description: 'Log every user sign-in and sign-out from Dataverse',                             type: 'bool' },
  { key: 'useraccessauditinginterval',        label: 'User sign-in interval',              description: 'How frequently user access is recorded (hours)',                                  type: 'interval' },
  { key: 'isreadauditenabled',                label: 'Activity / Read logging',            description: 'Log record read and retrieval operations in addition to writes',                   type: 'bool' },
  { key: 'issendcuaauditlogtopurviewenabled', label: 'Send activity/CUA logs to Purview', description: 'Forward Common User Activity logs to Microsoft Purview for compliance analysis',  type: 'bool' },
  { key: 'isuploadcualogtodataverseenabled',  label: 'CUA log upload to Dataverse',       description: 'Store Common User Activity logs directly in Dataverse tables',                    type: 'bool' },
  { key: 'auditretentionperiodv2',            label: 'Event log retention',               description: 'Duration audit records are kept; 90 days is the standard default, -1 = forever', type: 'retention' },
  { key: 'auditsettings',                     label: 'AuditSettings JSON',                description: 'Additional audit feature flags stored as a JSON blob in the organizations table', type: 'auditsettings' },
]

// ─── Main component ───────────────────────────────────────────────────────────
export function AuditingSettingsSection({ orgData }: AuditingSettingsSectionProps) {
  if (!orgData || orgData.accessDenied) return null

  const masterAuditEnabled = orgData['isauditenabled']
  const isMasterDisabled = masterAuditEnabled === false

  const hasAuditData = AUDIT_FIELDS.some(f => f.key in orgData)
  if (!hasAuditData) return null

  return (
    <div className="mb-6">
      {/* Alert banner when master auditing is off */}
      {isMasterDisabled && (
        <div className="flex gap-3 p-4 mb-4 rounded-xl border-2 border-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg)">
          <ShieldExclamationIcon className="w-6 h-6 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-bold text-(--portal-standard-danger-text)">Auditing is Disabled</div>
            <div className="text-xs text-(--portal-standard-danger-text) mt-0.5">
              Dataverse auditing is turned off for this environment. Changes to records, user access, and sensitive
              operations are not being tracked. Enable auditing to maintain compliance and visibility.
            </div>
          </div>
        </div>
      )}

      {/* Green confirmation when master auditing is on */}
      {masterAuditEnabled === true && (
        <div className="flex gap-3 p-3 mb-4 rounded-lg border border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-bg)">
          <CheckCircleIcon className="w-5 h-5 text-(--portal-standard-success-text) flex-shrink-0 mt-0.5" />
          <div className="text-xs text-(--portal-standard-success-text)">
            <span className="font-semibold">Auditing is active</span> — review sub-settings below to confirm all required categories are enabled.
          </div>
        </div>
      )}

      {/* Settings card */}
      <div className={`rounded-xl border-2 overflow-hidden ${
        isMasterDisabled ? 'border-(--portal-standard-danger-text)/30' : 'border-(--portal-standard-border)'
      }`}>
        {/* Card header */}
        <div className={`px-4 py-3 flex items-center gap-2 ${
          isMasterDisabled ? 'bg-(--portal-standard-danger-bg)' : 'bg-(--portal-standard-surface)'
        }`}>
          <ShieldExclamationIcon className={`w-4 h-4 ${isMasterDisabled ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-muted)'}`} />
          <span className="text-sm font-semibold text-(--portal-standard-text)">Dataverse Auditing Settings</span>
          <span className="text-xs text-(--portal-standard-muted) ml-1">— organizations table</span>
        </div>

        <div className="divide-y divide-(--portal-standard-border)">
          {AUDIT_FIELDS.map(field => {
            const raw = orgData[field.key]
            if (!(field.key in orgData)) return null

            const rowBg =
              field.type === 'bool' && raw === false && field.critical  ? 'bg-(--portal-standard-danger-bg)'
              : field.type === 'bool' && raw === false                   ? 'bg-(--portal-standard-warning-bg)'
              : ''

            const labelColor =
              field.type === 'bool' && raw === false && field.critical  ? 'text-(--portal-standard-danger-text)'
              : field.type === 'bool' && raw === false                   ? 'text-(--portal-standard-warning-text)'
              : 'text-(--portal-standard-text)'

            // auditsettings is wide → stack vertically
            const isWide = field.type === 'auditsettings'

            return (
              <div key={field.key} className={`px-4 py-3 ${rowBg} ${isWide ? 'flex flex-col gap-2' : 'flex items-start justify-between gap-4'}`}>
                <div className="min-w-0 flex-1">
                  <div className={`text-sm font-medium ${labelColor}`}>{field.label}</div>
                  <div className="text-xs text-(--portal-standard-muted) mt-0.5">{field.description}</div>
                </div>
                <div className={isWide ? 'w-full' : 'flex-shrink-0'}>
                  {field.type === 'bool'         && <AuditToggle value={raw as boolean} critical={field.critical} />}
                  {field.type === 'retention'     && <RetentionDisplay value={raw} />}
                  {field.type === 'interval'      && <IntervalDisplay value={raw} />}
                  {field.type === 'auditsettings' && <AuditSettingsDisplay value={raw} />}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
