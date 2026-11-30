'use client'

import type { Bot, QuarantineStatus, ConsentBypassStatus } from '../types/botTypes'
import { parseGptMetadata, translateComponentType } from '../utils/botParsers'

interface GptMetadataPanelProps {
  bot: Bot
  quarantineStatuses: Record<string, QuarantineStatus>
  quarantineActionLoading: string | null
  quarantineError: string | null
  quarantineSuccess: string | null
  consentBypassStatuses: Record<string, ConsentBypassStatus>
  consentBypassActionLoading: string | null
  onQuarantineAction: (botId: string, quarantine: boolean) => Promise<void>
  onConsentBypassAction: (botId: string, adminConsentBypass: boolean) => Promise<void>
}

export default function GptMetadataPanel({
  bot: b,
  quarantineStatuses,
  quarantineActionLoading,
  quarantineError,
  quarantineSuccess,
  consentBypassStatuses,
  consentBypassActionLoading,
  onQuarantineAction,
  onConsentBypassAction,
}: GptMetadataPanelProps) {
  const metadataItems = (b.components || []).flatMap((comp, idx) => {
    const content = comp.data || comp.content
    if (!content) return []
    const metadata = parseGptMetadata(content)
    if (!metadata) return []
    return [
      {
        key: comp.botcomponentid || `${comp.name || 'component'}-${idx}`,
        componentName: comp.name || `Component ${idx + 1}`,
        componentType: translateComponentType(
          comp.componenttype,
          comp['componenttype@OData.Community.Display.V1.FormattedValue'],
        ),
        metadata,
      },
    ]
  })

  if (!metadataItems.length) return null

  return (
    <div className="border-t border-(--portal-standard-border) pt-4">
      <div className="space-y-3">
        {metadataItems.map((item, itemIndex) => {
          const entries = Object.entries(item.metadata)
          const findEntry = (...keys: string[]) => {
            const lowered = keys.map((k) => k.toLowerCase())
            return entries.find(([key]) => lowered.includes(key.toLowerCase()))
          }

          const modelUsed =
            findEntry(
              'modelNameHint',
              'modelDisplayName',
              'modelName',
              'deploymentName',
              'modelId',
              'model',
              'languageModel',
            )?.[1] ?? '-'
          const instructions = findEntry('instructions')?.[1]
          const starters = findEntry('conversationStarters')?.[1]
          const webBrowsing = findEntry('webBrowsing', 'web_browsing')?.[1]
          const codeInterpreter = findEntry('codeInterpreter', 'code_interpreter')?.[1]

          const toggleValue = (value: any): boolean | null => {
            if (value === true || value === 'true') return true
            if (value === false || value === 'false') return false
            return null
          }

          const webBrowsingEnabled = toggleValue(webBrowsing)
          const codeInterpreterEnabled = toggleValue(codeInterpreter)
          const isGenerativeAi = item.componentType.toLowerCase().includes('generative')

          return (
            <div
              key={`${item.key}-${itemIndex}`}
              className="rounded-lg border border-(--portal-standard-info-text)/30 bg-gradient-to-r from-blue-50 to-portal-accent-indigo-bg dark:from-blue-950/30 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-(--portal-standard-info-text)">
                    {item.componentName}
                  </div>
                  <div className="text-xs text-(--portal-standard-info-text)">
                    Type: {item.componentType}
                  </div>
                </div>
              </div>

              {isGenerativeAi && (
                <div className="bg-white dark:bg-(--portal-standard-panel)/50 rounded p-3 border border-(--portal-standard-info-text)/30 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 text-sm">
                    <div>
                      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-1">
                        Schema
                      </div>
                      <div className="text-(--portal-standard-text) break-words">
                        {b.schemaname || '-'}
                      </div>
                    </div>
                    <div>
                      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-1">
                        Bot ID
                      </div>
                      <div className="font-mono text-xs text-(--portal-standard-text) break-all">
                        {b.botid || '-'}
                      </div>
                    </div>
                    <div>
                      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-1">
                        Status
                      </div>
                      <div className="text-(--portal-standard-text)">
                        {b['statuscode@OData.Community.Display.V1.FormattedValue'] ||
                          b.statuscode ||
                          '-'}
                      </div>
                    </div>
                    <div>
                      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-1">
                        Model Used
                      </div>
                      <div className="text-(--portal-standard-text) break-words">
                        {String(modelUsed)}
                      </div>
                    </div>
                    <QuarantineStatusCell
                      botId={b.botid}
                      quarantineStatuses={quarantineStatuses}
                      quarantineActionLoading={quarantineActionLoading}
                      onQuarantineAction={onQuarantineAction}
                    />
                    <ConsentBypassCell
                      botId={b.botid}
                      consentBypassStatuses={consentBypassStatuses}
                      consentBypassActionLoading={consentBypassActionLoading}
                      onConsentBypassAction={onConsentBypassAction}
                    />
                  </div>

                  {(quarantineSuccess || quarantineError) && (
                    <div className="flex items-center gap-2 flex-wrap">
                      {quarantineSuccess && (
                        <div className="px-3 py-1.5 text-xs bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/30 rounded">
                          {quarantineSuccess}
                        </div>
                      )}
                      {quarantineError && (
                        <div className="px-3 py-1.5 text-xs bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/30 rounded">
                          {quarantineError}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="bg-white dark:bg-(--portal-standard-panel)/50 rounded p-3 border border-(--portal-standard-info-text)/30">
                <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-2">
                  Capabilities
                </div>
                <div className="space-y-2 text-sm text-(--portal-standard-text)">
                  {webBrowsingEnabled !== null && (
                    <div className="flex items-center gap-2">
                      <span>Web Browsing</span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${
                          webBrowsingEnabled
                            ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                            : 'bg-(--portal-standard-border)/50 text-(--portal-standard-text)'
                        }`}
                      >
                        {webBrowsingEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                  )}
                  {codeInterpreterEnabled !== null && (
                    <div className="flex items-center gap-2">
                      <span>Code Interpreter</span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${
                          codeInterpreterEnabled
                            ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                            : 'bg-(--portal-standard-border)/50 text-(--portal-standard-text)'
                        }`}
                      >
                        {codeInterpreterEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {(instructions || starters) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {instructions && (
                    <div className="bg-white dark:bg-(--portal-standard-panel)/50 rounded p-3 border border-(--portal-standard-info-text)/30">
                      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-1">
                        Instructions
                      </div>
                      <div className="text-sm text-(--portal-standard-text) whitespace-pre-wrap">
                        {String(instructions)}
                      </div>
                    </div>
                  )}
                  {starters && (
                    <div className="bg-white dark:bg-(--portal-standard-panel)/50 rounded p-3 border border-(--portal-standard-info-text)/30">
                      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-1">
                        Conversation Starters
                      </div>
                      <ul className="list-disc list-inside space-y-1 text-sm text-(--portal-standard-text)">
                        {String(starters)
                          .split('\n')
                          .filter(Boolean)
                          .map((line, lineIndex) => (
                            <li key={lineIndex} className="ml-2">
                              {line}
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface QuarantineStatusCellProps {
  botId?: string
  quarantineStatuses: Record<string, QuarantineStatus>
  quarantineActionLoading: string | null
  onQuarantineAction: (botId: string, quarantine: boolean) => Promise<void>
}

export function QuarantineStatusCell({
  botId,
  quarantineStatuses,
  quarantineActionLoading,
  onQuarantineAction,
}: QuarantineStatusCellProps) {
  const qStatus = botId ? quarantineStatuses[botId] : undefined
  const known = Boolean(qStatus) && !qStatus?.loading && !qStatus?.unknown

  return (
    <div
      className={`rounded-lg p-2 transition-colors ${
        botId && qStatus && known
          ? qStatus.isQuarantined
            ? 'bg-(--portal-standard-danger-bg) border-2 border-(--portal-standard-danger-text)'
            : 'bg-(--portal-standard-success-bg) border-2 border-(--portal-standard-success-text)'
          : 'border-2 border-transparent'
      }`}
    >
      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-2 text-center">
        Quarantine Status
      </div>
      <div className="flex flex-col items-center gap-2">
        {botId && qStatus?.loading ? (
          <span className="text-xs text-(--portal-standard-muted)">Loading...</span>
        ) : botId && qStatus && !known ? (
          <>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold tracking-wide bg-(--portal-standard-border)/50 text-(--portal-standard-text)">
              <span className="inline-block w-2 h-2 rounded-full bg-gray-400 dark:bg-gray-500" />
              Unknown
            </span>
            <span className="text-[11px] text-(--portal-standard-muted) text-center">
              Could not read the current quarantine state
            </span>
          </>
        ) : botId && qStatus ? (
          <>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold tracking-wide ${
                qStatus.isQuarantined
                  ? 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
                  : 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
              }`}
            >
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  qStatus.isQuarantined
                    ? 'bg-red-500 dark:bg-red-400'
                    : 'bg-green-500 dark:bg-green-400 shadow-[0_0_5px_1px_rgba(34,197,94,0.7)]'
                }`}
              />
              {qStatus.isQuarantined ? 'Quarantined' : 'Active'}
            </span>
            <button
              type="button"
              onClick={() => {
                if (!botId || quarantineActionLoading === botId) return
                onQuarantineAction(botId, !qStatus.isQuarantined)
              }}
              disabled={quarantineActionLoading === botId}
              className={`relative inline-flex items-center w-40 h-8 rounded-full border transition-colors ${
                qStatus.isQuarantined
                  ? 'bg-(--portal-standard-danger-bg) border-(--portal-standard-danger-text)/30'
                  : 'bg-(--portal-standard-success-bg) border-(--portal-standard-success-text)'
              } ${quarantineActionLoading === botId ? 'opacity-60 cursor-not-allowed' : ''}`}
              aria-pressed={qStatus.isQuarantined}
              title={qStatus.isQuarantined ? 'Click to set Active' : 'Click to set Quarantined'}
            >
              <span className="absolute inset-y-0 left-0 w-1/2 z-20 pointer-events-none flex items-center justify-center text-[11px] font-semibold text-(--portal-standard-success-text)">
                Active
              </span>
              <span className="absolute inset-y-0 right-0 w-1/2 z-20 pointer-events-none flex items-center justify-center text-[11px] font-semibold text-(--portal-standard-danger-text)">
                Quarantined
              </span>
              <span
                className={`absolute top-0.5 z-10 h-6 w-[78px] rounded-full bg-white/85 dark:bg-(--portal-standard-panel)/85 shadow-sm border border-(--portal-standard-border) transition-transform duration-200 ${
                  qStatus.isQuarantined ? 'translate-x-[79px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </>
        ) : (
          <span className="text-xs text-(--portal-standard-muted)">-</span>
        )}
        {quarantineActionLoading === botId && (
          <span className="text-xs text-(--portal-standard-muted)">Working...</span>
        )}
      </div>
    </div>
  )
}

interface ConsentBypassCellProps {
  botId?: string
  consentBypassStatuses: Record<string, ConsentBypassStatus>
  consentBypassActionLoading: string | null
  onConsentBypassAction: (botId: string, adminConsentBypass: boolean) => Promise<void>
}

// Admin connector consent bypass. When enabled, end users are not prompted to
// consent to the connectors the agent uses.
// https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/set-connector-consent-bypass
function ConsentBypassCell({
  botId,
  consentBypassStatuses,
  consentBypassActionLoading,
  onConsentBypassAction,
}: ConsentBypassCellProps) {
  const status = botId ? consentBypassStatuses[botId] : undefined
  const busy = consentBypassActionLoading === botId
  const bypassed = status?.adminConsentBypass === true
  const known = Boolean(status) && !status?.loading && !status?.unknown

  return (
    <div
      className={`rounded-lg p-2 transition-colors ${
        known
          ? bypassed
            ? 'bg-(--portal-standard-warning-bg) border-2 border-(--portal-standard-warning-text)'
            : 'bg-(--portal-standard-success-bg) border-2 border-(--portal-standard-success-text)'
          : 'border-2 border-transparent'
      }`}
    >
      <div className="font-semibold text-(--portal-standard-text) text-xs uppercase tracking-wide mb-2 text-center">
        Connector Consent
      </div>
      <div className="flex flex-col items-center gap-2">
        {!botId ? (
          <span className="text-xs text-(--portal-standard-muted)">-</span>
        ) : status?.loading ? (
          <span className="text-xs text-(--portal-standard-muted)">Loading...</span>
        ) : (
          <>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold tracking-wide ${
                !known
                  ? 'bg-(--portal-standard-border)/50 text-(--portal-standard-text)'
                  : bypassed
                    ? 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
                    : 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
              }`}
            >
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  !known
                    ? 'bg-gray-400 dark:bg-gray-500'
                    : bypassed
                      ? 'bg-amber-500 dark:bg-amber-400'
                      : 'bg-green-500 dark:bg-green-400 shadow-[0_0_5px_1px_rgba(34,197,94,0.7)]'
                }`}
              />
              {!known ? 'Unknown' : bypassed ? 'Consent bypassed' : 'Consent required'}
            </span>
            <button
              type="button"
              onClick={() => {
                if (!botId || busy || !known) return
                onConsentBypassAction(botId, !bypassed)
              }}
              disabled={busy || !known}
              aria-pressed={known ? bypassed : undefined}
              className="portal-btn portal-btn-secondary portal-btn-xs mt-1 disabled:opacity-60 disabled:cursor-not-allowed"
              title={
                !known
                  ? 'Current connector consent bypass setting could not be read'
                  : bypassed
                    ? 'Require users to consent to this agent\u2019s connectors'
                    : 'Stop prompting users to consent to this agent\u2019s connectors'
              }
            >
              {!known ? 'Unavailable' : bypassed ? 'Require consent' : 'Bypass consent'}
            </button>
            {!known && (
              <span className="text-[11px] text-(--portal-standard-muted) text-center">
                Could not read current setting
              </span>
            )}
          </>
        )}
        {busy && <span className="text-xs text-(--portal-standard-muted)">Working...</span>}
      </div>
    </div>
  )
}
