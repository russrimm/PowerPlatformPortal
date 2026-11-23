'use client'

import { useState } from 'react'
import { toJson } from './format'

/** Read-only JSON viewer with a copy button. Content is rendered as text, never as markup. */
export default function JsonBlock({ label, value }: { label: string; value: unknown }) {
  const [copyStatus, setCopyStatus] = useState('')
  const text = toJson(value)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus(`${label} copied.`)
    } catch {
      setCopyStatus(`${label} could not be copied.`)
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{label}</h4>
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-xs" onClick={() => void copy()}>
          Copy {label.toLowerCase()}
        </button>
      </div>
      <pre className="portal-pill max-h-72 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap break-all">
        {text}
      </pre>
      <p role="status" className="sr-only">{copyStatus}</p>
    </div>
  )
}
