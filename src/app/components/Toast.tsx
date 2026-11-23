'use client'

import { createContext, useContext, useState, useCallback, useEffect, useMemo, ReactNode } from 'react'
import {
  XMarkIcon,
  CheckCircleIcon,
  XCircleIcon,
  InformationCircleIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

type ToastType = 'success' | 'error' | 'info' | 'warning'

interface Toast {
  id: string
  type: ToastType
  message: string
  duration?: number
}

// The visible toast list is intentionally not part of the context: it changes on
// every add/dismiss and would re-render every useToast() consumer in the app.
interface ToastContextType {
  showToast: (type: ToastType, message: string, duration?: number) => void
  removeToast: (id: string) => void
}

const ToastContext = createContext<ToastContextType | undefined>(undefined)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const removeToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id))
  }, [])

  const showToast = useCallback((type: ToastType, message: string, duration = 5000) => {
    const id = `toast-${Date.now()}-${Math.random()}`
    const toast: Toast = { id, type, message, duration }
    
    setToasts(prev => [...prev, toast])

    if (duration > 0) {
      setTimeout(() => {
        removeToast(id)
      }, duration)
    }
  }, [removeToast])

  const contextValue = useMemo(() => ({ showToast, removeToast }), [showToast, removeToast])

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <ToastContainer toasts={toasts} removeToast={removeToast} />
    </ToastContext.Provider>
  )
}

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) {
    throw new Error('useToast must be used within ToastProvider')
  }
  return context
}

function ToastContainer({ toasts, removeToast }: { toasts: Toast[]; removeToast: (id: string) => void }) {
  return (
    <div className="fixed top-4 right-4 z-50 flex flex-col gap-2 max-w-md">
      {toasts.map(toast => (
        <ToastItem key={toast.id} toast={toast} onClose={() => removeToast(toast.id)} />
      ))}
    </div>
  )
}

function ToastItem({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const styles = {
    success: 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-800 dark:text-green-300',
    error: 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300',
    warning: 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-300',
    info: 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300',
  }

  const icons = {
    success: <CheckCircleIcon className="w-5 h-5" />,
    error: <XCircleIcon className="w-5 h-5" />,
    warning: <InformationCircleIcon className="w-5 h-5" />,
    info: <InformationCircleIcon className="w-5 h-5" />,
  }

  return (
    <div
      className={`flex items-start gap-3 p-4 rounded-lg border shadow-lg animate-slide-in ${styles[toast.type]}`}
      role="alert"
    >
      {icons[toast.type]}
      <p className="flex-1 text-sm font-medium">{toast.message}</p>
      <button
        onClick={onClose}
        className="shrink-0 hover:opacity-70 transition"
        aria-label="Close"
      >
        <XMarkIcon className="w-5 h-5" />
      </button>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Result Dialog — themed success / error / warning / info modal used for
// operation completion messages (e.g. solution deploy, environment enable).
// Replaces blunt browser popups with a friendlier, site-styled panel.
// Use the imperative `showResultDialog({...})` from anywhere in the app
// (handlers, services, components). The ResultDialogProvider must be mounted
// once near the root (already wired into the root layout).
// ─────────────────────────────────────────────────────────────────────────────

export type ResultDialogType = 'success' | 'error' | 'warning' | 'info'

export interface ResultDialogDetail {
  label: string
  value: string
}

export interface ResultDialogOptions {
  type: ResultDialogType
  title: string
  message?: string
  details?: ResultDialogDetail[]
  warning?: string
  confirmText?: string
}

type ResultDialogListener = (opts: ResultDialogOptions) => void
const resultDialogListeners = new Set<ResultDialogListener>()
const pendingResultDialogs: ResultDialogOptions[] = []

/**
 * Show a themed result dialog. Safe to call from anywhere on the client.
 * Queues the request if no provider is mounted yet.
 */
export function showResultDialog(opts: ResultDialogOptions): void {
  if (typeof window === 'undefined') return
  if (resultDialogListeners.size === 0) {
    console.warn('ResultDialogProvider is not mounted; queuing result dialog until it mounts.')
    pendingResultDialogs.push(opts)
    return
  }
  resultDialogListeners.forEach((listener) => listener(opts))
}

export function ResultDialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<ResultDialogOptions[]>([])
  const current = queue[0] ?? null

  useEffect(() => {
    const handler: ResultDialogListener = (opts) => setQueue((prev) => [...prev, opts])
    resultDialogListeners.add(handler)
    if (pendingResultDialogs.length > 0) {
      const pending = pendingResultDialogs.splice(0)
      queueMicrotask(() => setQueue((prev) => [...prev, ...pending]))
    }
    return () => {
      resultDialogListeners.delete(handler)
    }
  }, [])

  const close = useCallback(() => {
    setQueue((prev) => prev.slice(1))
  }, [])

  useEffect(() => {
    if (!current) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, close])

  return (
    <>
      {children}
      {current && <ResultDialog opts={current} onClose={close} />}
    </>
  )
}

const RESULT_DIALOG_ACCENTS = {
  success: {
    Icon: CheckCircleIcon,
    iconWrap:
      'bg-emerald-50 dark:bg-emerald-500/15 ring-emerald-100 dark:ring-emerald-500/20 text-emerald-600 dark:text-emerald-400',
    button:
      'bg-emerald-600 hover:bg-emerald-700 focus-visible:ring-emerald-500 dark:bg-emerald-500 dark:hover:bg-emerald-400',
  },
  error: {
    Icon: XCircleIcon,
    iconWrap:
      'bg-rose-50 dark:bg-rose-500/15 ring-rose-100 dark:ring-rose-500/20 text-rose-600 dark:text-rose-400',
    button:
      'bg-rose-600 hover:bg-rose-700 focus-visible:ring-rose-500 dark:bg-rose-500 dark:hover:bg-rose-400',
  },
  warning: {
    Icon: ExclamationTriangleIcon,
    iconWrap:
      'bg-amber-50 dark:bg-amber-500/15 ring-amber-100 dark:ring-amber-500/20 text-amber-600 dark:text-amber-400',
    button:
      'bg-amber-600 hover:bg-amber-700 focus-visible:ring-amber-500 dark:bg-amber-500 dark:hover:bg-amber-400',
  },
  info: {
    Icon: InformationCircleIcon,
    iconWrap:
      'bg-sky-50 dark:bg-sky-500/15 ring-sky-100 dark:ring-sky-500/20 text-sky-600 dark:text-sky-400',
    button:
      'bg-sky-600 hover:bg-sky-700 focus-visible:ring-sky-500 dark:bg-sky-500 dark:hover:bg-sky-400',
  },
} as const

function ResultDialog({ opts, onClose }: { opts: ResultDialogOptions; onClose: () => void }) {
  const accent = RESULT_DIALOG_ACCENTS[opts.type]
  const Icon = accent.Icon

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="sm"
        showClose={false}
        unstyled
        aria-describedby={opts.message ? 'result-dialog-message' : undefined}
        className="portal-card border border-white/60 dark:border-slate-700/50 rounded-2xl shadow-2xl max-w-md w-full mx-auto overflow-hidden animate-result-pop"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-700/40 transition"
        >
          <XMarkIcon className="w-5 h-5" />
        </button>

        <div className="px-6 pt-7 pb-2 flex flex-col items-center text-center">
          <div className={`flex items-center justify-center w-16 h-16 rounded-full ring-8 ${accent.iconWrap} mb-4`}>
            <Icon className="w-9 h-9" aria-hidden="true" />
          </div>
          <DialogTitle
            className="text-lg font-semibold text-slate-900 dark:text-slate-100"
          >
            {opts.title}
          </DialogTitle>
          {opts.message ? (
            <p id="result-dialog-message" className="mt-2 text-sm text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed">
              {opts.message}
            </p>
          ) : null}
        </div>

        {(opts.details?.length || opts.warning) ? (
          <div className="px-6 pb-4 space-y-3 text-left">
            {opts.details?.length ? (
              <dl className="rounded-lg border border-slate-200 dark:border-slate-700/60 bg-slate-50/70 dark:bg-slate-800/40 divide-y divide-slate-200 dark:divide-slate-700/60">
                {opts.details.map((detail, index) => (
                  <div key={index} className="flex items-start justify-between gap-4 px-3 py-2">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0">
                      {detail.label}
                    </dt>
                    <dd className="text-xs text-slate-700 dark:text-slate-200 text-right break-all">
                      {detail.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {opts.warning ? (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="leading-relaxed">{opts.warning}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="px-6 pb-6 pt-2 flex justify-center">
          <button
            type="button"
            onClick={onClose}
            autoFocus
            className={`inline-flex items-center justify-center min-w-[110px] px-4 py-2 rounded-lg text-sm font-semibold text-white shadow-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 ${accent.button}`}
          >
            {opts.confirmText || 'Done'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
