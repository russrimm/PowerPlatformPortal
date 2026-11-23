'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import type { MigrationPrepReport } from '@/lib/copilot-studio/migration-prep'
import {
  DEFAULT_PUBLISHER_PREFIX,
  MAX_DISPLAY_NAME_LENGTH,
  REQUIRED_PAC_VERSION,
  buildCommandPlan,
  buildMigrationBrief,
  defaultTargetDisplayName,
  suggestShorterDisplayNames,
  validatePublisherPrefix,
  validateTargetDisplayName,
} from '@/lib/copilot-studio/migration-commands'

const PLUGIN_REPO_URL = 'https://github.com/microsoft/copilot-studio-plugin'
const DEFAULT_OUTPUT_DIR = 'C:/copilot-agents'

interface Props {
  isOpen: boolean
  onClose: () => void
  botId: string
  agentDisplayName: string
  schemaName: string | null
  instanceUrl: string
  environmentId: string
}

// ─── Copy button ──────────────────────────────────────────────────────────────

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!copied && !failed) return
    const timer = setTimeout(() => { setCopied(false); setFailed(false) }, 2000)
    return () => clearTimeout(timer)
  }, [copied, failed])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setFailed(false)
      setCopied(true)
    } catch {
      setCopied(false)
      setFailed(true)
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={copied ? `${label} copied` : failed ? `Could not copy ${label}` : `Copy ${label}`}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-(--portal-standard-border) px-2 py-1 text-xs text-(--portal-standard-muted) transition hover:bg-(--portal-standard-border)/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <ClipboardDocumentIcon className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : failed ? 'Copy failed' : 'Copy'}
    </button>
  )
}

function CommandBlock({ commands, label }: { commands: string[]; label: string }) {
  const joined = commands.join('\n')
  return (
    <div className="flex items-start gap-2 rounded-lg bg-slate-900 p-3 dark:bg-black/50">
      <pre className="flex-1 overflow-x-auto text-xs leading-relaxed text-slate-100">
        <code>{joined}</code>
      </pre>
      <CopyButton value={joined} label={label} />
    </div>
  )
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-sm font-semibold text-(--portal-standard-text)">{children}</h3>
  )
}

// ─── Decision badge ───────────────────────────────────────────────────────────

function DecisionBadge({ decision }: { decision: 'migrate' | 'manual' }) {
  const isMigrate = decision === 'migrate'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
        isMigrate
          ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
          : 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
      }`}
    >
      {isMigrate ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : <ExclamationTriangleIcon className="h-3 w-3" aria-hidden="true" />}
      {isMigrate ? 'Auto-convert' : 'Manual'}
    </span>
  )
}

// ─── Modal ────────────────────────────────────────────────────────────────────

type MigrationAction = MigrationPrepReport['actions'][number]

const MIGRATION_ACTION_COLUMNS: DataTableColumn<MigrationAction>[] = [
  {
    key: 'action',
    header: 'Action',
    rowHeader: true,
    className: 'align-top wrap-anywhere',
    cell: (action) => (
      <>
        <span className="font-medium text-(--portal-standard-text)">{action.displayName ?? action.name}</span>
        <span className="block text-xs text-(--portal-standard-muted)">{action.name}</span>
      </>
    ),
    exportValue: (action) => action.name,
  },
  {
    key: 'toolKind',
    header: 'Modern tool',
    className: 'align-top text-(--portal-standard-muted)',
    cell: (action) => action.toolKind ?? '—',
  },
  {
    key: 'decision',
    header: 'Decision',
    className: 'align-top',
    cell: (action) => <DecisionBadge decision={action.decision} />,
    exportValue: (action) => action.decision,
  },
  {
    key: 'reason',
    header: 'Notes',
    className: 'align-top text-xs text-(--portal-standard-muted) wrap-anywhere',
    cell: (action) => action.reason,
  },
]

export default function MigrationPrepModal({
  isOpen,
  onClose,
  botId,
  agentDisplayName,
  schemaName,
  instanceUrl,
  environmentId,
}: Props) {
  const [report, setReport] = useState<MigrationPrepReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [targetDisplayName, setTargetDisplayName] = useState('')
  const [publisherPrefix, setPublisherPrefix] = useState(DEFAULT_PUBLISHER_PREFIX)
  const [outputDir, setOutputDir] = useState(DEFAULT_OUTPUT_DIR)

  const loadReport = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(
        `/api/power-platform/copilot-studio/agents/${encodeURIComponent(botId)}/migration-prep`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instanceUrl, environmentId, agentDisplayName, schemaName }),
        },
      )
      const json = (await res.json()) as MigrationPrepReport & { error?: string }
      if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`)
      setReport(json)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Migration pre-flight failed')
      setReport(null)
    } finally {
      setLoading(false)
    }
  }, [botId, instanceUrl, environmentId, agentDisplayName, schemaName])

  // Load on open; reset everything on close so a reopen starts clean.
  useEffect(() => {
    if (!isOpen) {
      setReport(null)
      setError(null)
      setLoading(false)
      return
    }
    setTargetDisplayName(defaultTargetDisplayName(agentDisplayName))
    setPublisherPrefix(DEFAULT_PUBLISHER_PREFIX)
    setOutputDir(DEFAULT_OUTPUT_DIR)
    void loadReport()
  }, [isOpen, agentDisplayName, loadReport])

  const nameError = validateTargetDisplayName(targetDisplayName)
  const prefixError = validatePublisherPrefix(publisherPrefix)
  const shorterNames = useMemo(
    () => (nameError ? suggestShorterDisplayNames(agentDisplayName) : []),
    [nameError, agentDisplayName],
  )

  const commandPlan = useMemo(
    () =>
      buildCommandPlan({
        botIdOrSchemaName: schemaName ?? botId,
        environmentId,
        targetDisplayName: targetDisplayName.trim() || defaultTargetDisplayName(agentDisplayName),
        publisherPrefix: publisherPrefix.trim() || DEFAULT_PUBLISHER_PREFIX,
        outputDir: outputDir.trim() || DEFAULT_OUTPUT_DIR,
      }),
    [schemaName, botId, environmentId, targetDisplayName, publisherPrefix, outputDir, agentDisplayName],
  )

  function downloadBrief() {
    if (!report) return
    const markdown = buildMigrationBrief(report, {
      targetDisplayName: targetDisplayName.trim(),
      publisherPrefix: publisherPrefix.trim(),
      outputDir: outputDir.trim(),
    })
    const slug = agentDisplayName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `migration-brief-${slug || 'agent'}.md`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="2xl">
        <DialogHeader>
          <DialogTitle>Prepare migration to a modern agent</DialogTitle>
          <DialogDescription>
            Portal 360° checks what can be migrated and generates the commands. The migration itself
            runs on your machine with the Power Platform CLI, under your own credentials.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-6">
          <div aria-live="polite" className="sr-only">
            {loading ? 'Analyzing the source agent' : report ? 'Analysis complete' : ''}
          </div>

          {loading && (
            <p className="py-8 text-center text-sm text-(--portal-standard-muted)">
              Analyzing {agentDisplayName}…
            </p>
          )}

          {error && !loading && (
            <div
              role="alert"
              className="rounded-lg border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-3 text-sm text-(--portal-standard-danger-text)"
            >
              <p>{error}</p>
              <button
                type="button"
                onClick={() => void loadReport()}
                className="mt-2 rounded-md border border-(--portal-standard-danger-text)/30 px-2 py-1 text-xs transition hover:bg-(--portal-standard-danger-bg) focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                Try again
              </button>
            </div>
          )}

          {report && !loading && (
            <>
              {/* Experimental-tool notice — the plugin's own warning, not ours to soften. */}
              <div className="rounded-lg border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-3 text-sm text-(--portal-standard-warning-text)">
                <p className="flex items-start gap-2">
                  <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    The migration plugin is an experimental research project, not a supported Microsoft
                    product. It generates YAML that can contain errors — review it before pushing, and
                    never migrate straight into production.{' '}
                    <a
                      href={PLUGIN_REPO_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-medium underline"
                    >
                      Read the repo
                      <ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </span>
                </p>
              </div>

              {report.warnings.length > 0 && (
                <section className="space-y-2">
                  <SectionHeading>Before you start</SectionHeading>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-(--portal-standard-muted)">
                    {report.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </section>
              )}

              {/* Inventory */}
              <section className="space-y-2">
                <SectionHeading>Source inventory</SectionHeading>
                <p className="text-sm text-(--portal-standard-muted)">
                  {report.componentTotal} component{report.componentTotal === 1 ? '' : 's'} in{' '}
                  {agentDisplayName}.
                </p>
                {report.groups.length > 0 && (
                  <ul className="flex flex-wrap gap-2">
                    {report.groups.map((group) => (
                      <li
                        key={group.key}
                        className="rounded-full bg-(--portal-standard-surface) px-3 py-1 text-xs text-(--portal-standard-text)"
                      >
                        {group.label}: <strong>{group.count}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Action decisions */}
              <section className="space-y-2">
                <SectionHeading>Actions and tools</SectionHeading>
                {report.actions.length === 0 ? (
                  <p className="text-sm text-(--portal-standard-muted)">
                    No legacy actions found, so no tools will be auto-converted.
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-(--portal-standard-muted)">
                      {report.actionTotals.migrate} will be converted automatically,{' '}
                      {report.actionTotals.manual} need manual handling.
                    </p>
                    <DataTable
                      caption="Predicted migration decision for each legacy action"
                      columns={MIGRATION_ACTION_COLUMNS}
                      rows={report.actions}
                      getRowKey={(action) => action.name}
                    />
                  </>
                )}
              </section>

              {/* Decisions */}
              <section className="space-y-3">
                <SectionHeading>Decisions</SectionHeading>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="migration-target-name"
                      className="mb-1 block text-xs font-medium text-(--portal-standard-muted)"
                    >
                      Migrated agent display name
                    </label>
                    <input
                      id="migration-target-name"
                      type="text"
                      value={targetDisplayName}
                      onChange={(e) => setTargetDisplayName(e.target.value)}
                      maxLength={120}
                      aria-invalid={nameError ? true : undefined}
                      aria-describedby="migration-target-name-help"
                      className="w-full rounded-lg border border-(--portal-standard-border) px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) dark:bg-(--portal-standard-panel)"
                    />
                    <p
                      id="migration-target-name-help"
                      className={`mt-1 text-xs ${nameError ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-muted)'}`}
                    >
                      {nameError ?? `${targetDisplayName.trim().length}/${MAX_DISPLAY_NAME_LENGTH} characters.`}
                    </p>
                    {shorterNames.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {shorterNames.map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            onClick={() => setTargetDisplayName(suggestion)}
                            className="rounded-full border border-(--portal-standard-border) px-2 py-0.5 text-xs text-(--portal-standard-muted) transition hover:bg-(--portal-standard-border)/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
                          >
                            Use “{suggestion}”
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="migration-prefix"
                      className="mb-1 block text-xs font-medium text-(--portal-standard-muted)"
                    >
                      Publisher prefix
                    </label>
                    <input
                      id="migration-prefix"
                      type="text"
                      value={publisherPrefix}
                      onChange={(e) => setPublisherPrefix(e.target.value)}
                      maxLength={8}
                      aria-invalid={prefixError ? true : undefined}
                      aria-describedby="migration-prefix-help"
                      className="w-full rounded-lg border border-(--portal-standard-border) px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) dark:bg-(--portal-standard-panel)"
                    />
                    <p
                      id="migration-prefix-help"
                      className={`mt-1 text-xs ${prefixError ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-muted)'}`}
                    >
                      {prefixError ?? '2-8 alphanumeric characters, starting with a letter.'}
                    </p>
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="migration-output-dir"
                      className="mb-1 block text-xs font-medium text-(--portal-standard-muted)"
                    >
                      Local folder to clone into
                    </label>
                    <input
                      id="migration-output-dir"
                      type="text"
                      value={outputDir}
                      onChange={(e) => setOutputDir(e.target.value)}
                      maxLength={260}
                      aria-describedby="migration-output-dir-help"
                      className="w-full rounded-lg border border-(--portal-standard-border) px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) dark:bg-(--portal-standard-panel)"
                    />
                    <p id="migration-output-dir-help" className="mt-1 text-xs text-(--portal-standard-muted)">
                      The migrated agent is created in the same environment as the source
                      ({environmentId}). Cross-environment migration is not supported.
                    </p>
                  </div>
                </div>
              </section>

              {/* Commands */}
              <section className="space-y-3">
                <SectionHeading>Run this on your machine</SectionHeading>
                <p className="text-sm text-(--portal-standard-muted)">
                  Requires Power Platform CLI {REQUIRED_PAC_VERSION} or later.
                </p>
                <ol className="space-y-3">
                  {commandPlan.map((step) => (
                    <li key={step.title} className="space-y-1.5">
                      <p className="text-sm font-medium text-(--portal-standard-text)">{step.title}</p>
                      <p className="text-xs text-(--portal-standard-muted)">{step.detail}</p>
                      <CommandBlock commands={step.commands} label={step.title} />
                    </li>
                  ))}
                </ol>
              </section>
            </>
          )}
        </DialogBody>

        <DialogFooter>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-(--portal-standard-border) px-3 py-1.5 text-sm text-(--portal-standard-muted) transition hover:bg-(--portal-standard-border)/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
          >
            Close
          </button>
          <button
            type="button"
            onClick={downloadBrief}
            disabled={!report || Boolean(nameError) || Boolean(prefixError)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-(--portal-standard-action) px-3 py-1.5 text-sm font-medium text-white transition hover:bg-(--portal-standard-action-hover) focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
            Download migration brief
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
