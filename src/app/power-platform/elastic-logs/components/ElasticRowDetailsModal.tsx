'use client'

import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  DialogClose,
} from '@/components/ui/dialog'

export type ElasticRow = Record<string, unknown>

interface ElasticRowDetailsModalProps {
  open: boolean
  onClose: () => void
  row: ElasticRow | null
  tableDisplayName: string
  /** Column keys in the order the results table shows them. */
  columns: string[]
  /** Resolves a Dataverse formatted-value annotation for a column, when present. */
  getFormattedValue: (row: ElasticRow, column: string) => string | null
}

function isPlainValue(value: unknown): boolean {
  return value === null || value === undefined || typeof value !== 'object'
}

function toDisplayString(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value === '' ? '—' : value
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export default function ElasticRowDetailsModal({
  open,
  onClose,
  row,
  tableDisplayName,
  columns,
  getFormattedValue,
}: ElasticRowDetailsModalProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  if (!row) return null

  const rawJson = (() => {
    try {
      return JSON.stringify(row, null, 2)
    } catch {
      return String(row)
    }
  })()

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawJson)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    window.setTimeout(() => setCopyState('idle'), 2000)
  }

  const scalarColumns = columns.filter((column) => isPlainValue(row[column]))
  const complexColumns = columns.filter((column) => !isPlainValue(row[column]))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setCopyState('idle')
          onClose()
        }
      }}
    >
      <DialogContent size="2xl">
        <DialogHeader>
          <DialogTitle>Row details</DialogTitle>
          <DialogDescription>{tableDisplayName}</DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-6">
          {scalarColumns.length > 0 && (
            <section aria-labelledby="elastic-row-fields-heading">
              <h3
                id="elastic-row-fields-heading"
                className="mb-2 text-sm font-semibold text-(--portal-standard-text)"
              >
                Columns
              </h3>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                {scalarColumns.map((column) => {
                  const formatted = getFormattedValue(row, column)
                  const raw = toDisplayString(row[column])
                  return (
                    <div key={column} className="min-w-0">
                      <dt className="font-mono text-xs text-(--portal-standard-muted)">
                        {column}
                      </dt>
                      <dd className="break-words text-sm text-(--portal-standard-text)">
                        {formatted ?? raw}
                        {formatted && formatted !== raw && (
                          <span className="ml-2 font-mono text-xs text-(--portal-standard-muted)">
                            ({raw})
                          </span>
                        )}
                      </dd>
                    </div>
                  )
                })}
              </dl>
            </section>
          )}

          {complexColumns.map((column) => (
            <section key={column} aria-labelledby={`elastic-row-${column}-heading`}>
              <h3
                id={`elastic-row-${column}-heading`}
                className="mb-2 font-mono text-xs font-semibold text-(--portal-standard-text)"
              >
                {column}
              </h3>
              <pre className="max-h-72 overflow-auto rounded-md bg-(--portal-standard-surface) p-3 text-xs text-(--portal-standard-text)">
                {toDisplayString(row[column])}
              </pre>
            </section>
          ))}

          <section aria-labelledby="elastic-row-raw-heading">
            <h3
              id="elastic-row-raw-heading"
              className="mb-2 text-sm font-semibold text-(--portal-standard-text)"
            >
              Raw record
            </h3>
            <pre className="max-h-96 overflow-auto rounded-md bg-(--portal-standard-surface) p-3 text-xs text-(--portal-standard-text)">
              {rawJson}
            </pre>
          </section>
        </DialogBody>

        <DialogFooter>
          <span aria-live="polite" className="mr-auto text-xs text-(--portal-standard-muted)">
            {copyState === 'copied' && 'Copied to clipboard'}
            {copyState === 'failed' && 'Copy failed — select the text and copy manually'}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="rounded-md border border-(--portal-standard-border) px-3 py-1.5 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
          >
            Copy JSON
          </button>
          <DialogClose className="rounded-md bg-(--portal-standard-action) px-3 py-1.5 text-sm font-medium text-white hover:bg-(--portal-standard-action-hover) focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)">
            Close
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
