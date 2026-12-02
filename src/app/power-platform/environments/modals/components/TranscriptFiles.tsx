'use client'

import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { ArrowDownTrayIcon, PaperClipIcon } from '@heroicons/react/24/outline'
import { classifyAuthFailure } from '@/lib/clientAuthRecovery'
import {
  unavailableFileMessage,
  type TranscriptFileAttachment,
} from '@/lib/copilot-studio/transcriptFiles'

export interface TranscriptFileScope {
  instanceUrl: string
  botId: string
  transcriptId: string
}

interface TranscriptFilesValue {
  /** Files recorded on an activity, keyed by attachment position. */
  filesFor: (activity: object) => Map<number, TranscriptFileAttachment>
}

const TranscriptFilesContext = createContext<TranscriptFilesValue | null>(null)

const NO_FILES = new Map<number, TranscriptFileAttachment>()

/**
 * Supplies the transcript's file list to its activity bubbles. Activities are
 * matched by object identity with the detail response, whose order the
 * server's file positions refer to.
 */
export function TranscriptFilesProvider({
  activities,
  files,
  children,
}: {
  activities: readonly object[]
  files: readonly TranscriptFileAttachment[]
  children: React.ReactNode
}) {
  const byActivity = new Map<object, Map<number, TranscriptFileAttachment>>()
  for (const file of files) {
    const activity = activities[file.activityIndex]
    if (!activity) continue
    const entry = byActivity.get(activity) ?? new Map<number, TranscriptFileAttachment>()
    entry.set(file.attachmentIndex, file)
    byActivity.set(activity, entry)
  }
  const value: TranscriptFilesValue = {
    filesFor: (activity) => byActivity.get(activity) ?? NO_FILES,
  }
  return <TranscriptFilesContext.Provider value={value}>{children}</TranscriptFilesContext.Provider>
}

export function useTranscriptFiles(): TranscriptFilesValue | null {
  return useContext(TranscriptFilesContext)
}

function formatBytes(bytes: number | null): string | null {
  if (bytes === null) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const SENDER_LABELS: Record<TranscriptFileAttachment['sender'], string> = {
  user: 'Sent by user',
  agent: 'Sent by agent',
  unknown: 'Sender not recorded',
}

type DownloadState =
  | { status: 'idle' }
  | { status: 'downloading' }
  | { status: 'done' }
  | { status: 'error'; message: string }

async function errorMessage(response: Response): Promise<string> {
  if (response.status === 401) {
    // A consent or MFA gap is not an expired session; signing in again cannot fix it.
    const failure = classifyAuthFailure(response.status, await response.json().catch(() => null), 'transcript downloads')
    return failure && failure.kind !== 'session'
      ? failure.message
      : 'Your session needs to be renewed. Sign in again, then retry the download.'
  }
  if (response.status === 403) return 'You do not have access to download this file.'
  try {
    const body = (await response.json()) as { error?: unknown }
    if (typeof body.error === 'string' && body.error.length > 0 && body.error.length <= 300) return body.error
  } catch {
    // Fall through to the generic message.
  }
  return 'Could not download this file. Try again.'
}

function TranscriptFileItem({ file, scope }: { file: TranscriptFileAttachment; scope: TranscriptFileScope }) {
  const [state, setState] = useState<DownloadState>({ status: 'idle' })
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  const download = async () => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setState({ status: 'downloading' })
    try {
      const params = new URLSearchParams({
        instanceUrl: scope.instanceUrl,
        botId: scope.botId,
        transcriptId: scope.transcriptId,
        activityIndex: String(file.activityIndex),
        attachmentIndex: String(file.attachmentIndex),
        ...(file.activityId ? { activityId: file.activityId } : {}),
      })
      const response = await fetch(`/api/power-platform/dataverse/transcripts/files?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!response.ok) {
        const message = await errorMessage(response)
        if (!controller.signal.aborted) setState({ status: 'error', message })
        return
      }
      const blob = await response.blob()
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = file.fileName
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setState({ status: 'done' })
    } catch {
      if (!controller.signal.aborted) {
        setState({ status: 'error', message: 'The download did not complete. Try again.' })
      }
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  const size = formatBytes(file.sizeBytes)
  const origin = file.source === 'embedded' ? 'Embedded in transcript' : `Linked from ${file.host ?? 'an unknown host'}`
  const details = [SENDER_LABELS[file.sender], file.contentType, size, origin].filter(Boolean).join(' · ')

  return (
    <div className="portal-card rounded-md border p-2 text-left text-xs">
      <div className="flex flex-wrap items-start gap-2">
        <PaperClipIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-all">{file.fileName}</p>
          <p className="portal-standard-muted break-words">{details}</p>
        </div>
        {file.downloadable && (
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm inline-flex items-center gap-1"
            onClick={() => void download()}
            disabled={state.status === 'downloading'}
            aria-label={`Download ${file.fileName}`}
          >
            <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {state.status === 'downloading' ? 'Downloading…' : 'Download'}
          </button>
        )}
      </div>
      {!file.downloadable && file.unavailableReason && (
        <p className="portal-standard-muted mt-1 break-words">
          Not available for download. {unavailableFileMessage(file.unavailableReason)}
        </p>
      )}
      <p role="status" className={`mt-1 break-words ${state.status === 'error' ? 'portal-standard-status-danger rounded p-1' : ''}`}>
        {state.status === 'done' ? `Downloaded ${file.fileName}.` : state.status === 'error' ? state.message : ''}
      </p>
    </div>
  )
}

/**
 * Marks a file inside a chat bubble. Downloads stay in the conversation's file
 * list so each file has exactly one download control.
 */
export function TranscriptFileReference({ file }: { file: TranscriptFileAttachment }) {
  return (
    <p className="flex items-start gap-1 rounded bg-black/10 p-1.5 text-xs">
      <PaperClipIcon className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-all">
        File: {file.fileName}
        <span className="opacity-80">
          {file.downloadable ? ' · Download it from Files in this conversation.' : ' · Not available for download.'}
        </span>
      </span>
    </p>
  )
}

/** Lists every file transferred in the conversation, whatever view is shown. */
export function TranscriptFileList({ files, scope }: { files: readonly TranscriptFileAttachment[]; scope: TranscriptFileScope }) {
  if (files.length === 0) return null
  return (
    <section aria-label="Files in this conversation" className="space-y-1">
      <h4 className="text-xs font-semibold">Files in this conversation ({files.length})</h4>
      <p className="portal-standard-muted text-xs">
        Files are downloaded as-is for review. They come from conversation participants and may be unsafe to open.
      </p>
      <ul className="space-y-1">
        {files.map((file) => (
          <li key={`${file.activityIndex}-${file.attachmentIndex}`}>
            <TranscriptFileItem file={file} scope={scope} />
          </li>
        ))}
      </ul>
    </section>
  )
}
