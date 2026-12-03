'use client'

import React, { useState } from 'react'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import { classifyAuthFailure } from '@/lib/clientAuthRecovery'

export interface ChatActionItem {
  tool: string
  success: boolean
  label: string
  detail?: string
  sensitiveData?: { key: string; value: string; label: string }
  /** `pending_confirmation` comes from the server; `cancelled` is set locally. */
  status?: 'pending_confirmation' | 'cancelled'
  confirmation?: { token: string; expiresAt: string; lines: string[] }
}

function getLocalCsrfToken(): string | null {
  if (typeof document === 'undefined') return null
  for (const name of getCsrfCookieCandidates()) {
    const cookie = document.cookie.split('; ').find(c => c.startsWith(`${name}=`))
    if (cookie) {
      const token = decodeURIComponent(cookie.split('=')[1] ?? '').split('|')[0]
      if (token) return token
    }
  }
  return null
}

function failed(action: ChatActionItem, detail: string): ChatActionItem {
  return { tool: action.tool, success: false, label: `${action.label} — not applied`, detail }
}

interface Props {
  action: ChatActionItem
  /** Replaces this card with the outcome once the user decides. */
  onResolved: (next: ChatActionItem) => void
}

/**
 * Approval card for a write the assistant proposed. The server has already
 * validated the target and the details shown here; nothing has changed until
 * the user presses Approve, which redeems the single-use token.
 */
export default function ChatPendingActionCard({ action, onResolved }: Props) {
  const [busy, setBusy] = useState(false)

  if (action.status === 'cancelled') {
    return (
      <div role="status" className="flex items-start gap-1.5 text-xs rounded px-2 py-1 bg-neutral-800/60 text-neutral-300 border border-neutral-700">
        <span className="font-medium">{action.label}</span>
        <span className="opacity-70 ml-1">— {action.detail}</span>
      </div>
    )
  }

  const confirmation = action.confirmation
  if (!confirmation) return null

  const approve = async () => {
    if (busy) return
    if (Date.parse(confirmation.expiresAt) <= Date.now()) {
      onResolved(failed(action, 'This approval expired. Ask the assistant to propose it again.'))
      return
    }
    setBusy(true)
    try {
      const csrf = getLocalCsrfToken()
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({ confirmAction: confirmation.token }),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && Array.isArray(data?.actions) && data.actions[0]) {
        onResolved(data.actions[0] as ChatActionItem)
        return
      }
      const authFailure = classifyAuthFailure(res.status, data, 'this action')
      if (authFailure) {
        onResolved(failed(action, authFailure.kind === 'session'
          ? 'Your session needs to be refreshed. Sign in again, then ask the assistant to propose it again.'
          : authFailure.message))
        return
      }
      onResolved(failed(action, typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`))
    } catch {
      // The outcome is unknown: the request may have reached the server.
      onResolved(failed(action, 'The result is unknown because the request did not complete. Check the target before trying again.'))
    }
  }

  const cancel = () => {
    if (busy) return
    onResolved({ tool: action.tool, success: false, label: action.label, detail: 'Cancelled. No change was made.', status: 'cancelled' })
  }

  return (
    <div
      role="group"
      aria-label={`Approval needed: ${action.label}`}
      className="text-xs rounded px-2 py-2 bg-amber-900/20 text-amber-100 border border-amber-700/40"
    >
      <p className="font-medium">Approval needed: {action.label}</p>
      <ul className="mt-1 space-y-0.5 opacity-90 list-disc pl-4">
        {confirmation.lines.map((line, i) => (
          <li key={i} className="break-words">{line}</li>
        ))}
      </ul>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={approve}
          disabled={busy}
          aria-label={`Approve: ${action.label}`}
          className="px-2 py-1 rounded bg-amber-600 text-amber-950 font-medium hover:bg-amber-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          {busy ? 'Applying…' : 'Approve'}
        </button>
        <button
          type="button"
          onClick={cancel}
          disabled={busy}
          aria-label={`Cancel: ${action.label}`}
          className="px-2 py-1 rounded border border-neutral-500 text-neutral-100 hover:bg-neutral-800 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          Cancel
        </button>
      </div>
      <p className="mt-1 text-amber-200">Expires {new Date(confirmation.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Nothing has changed yet.</p>
    </div>
  )
}
