'use client'

/**
 * useConfirm — imperative replacement for `window.confirm()`/`window.prompt()`.
 *
 *   const confirm = useConfirm()
 *   if (!(await confirm({ title: 'Delete user?', description: '...' }))) return
 *   // proceed
 *
 * Two opt-in extensions cover typed-name and free-text prompts without a
 * second primitive:
 *   - `requireText` disables Confirm until the admin types an exact,
 *     case-sensitive match (e.g. the environment name before a delete/reset).
 *     Still resolves `Promise<boolean>`.
 *   - `input` renders a labelled free-text field (e.g. a backup label) and
 *     resolves the typed value (`Promise<string | false>`) instead of `true`.
 *
 * Mounted once at the root by `ConfirmProvider`.
 */

import * as React from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './alert-dialog'
import { Input } from './input'
import { Label } from './label'

export interface ConfirmTextRequirement {
  /** Label shown above the field, e.g. `Type "Contoso Dev" to confirm`. */
  label: string
  /** Exact, case-sensitive value the admin must type before Confirm enables. */
  expected: string
  placeholder?: string
}

export interface ConfirmInputField {
  label: string
  placeholder?: string
  /** Defaults to true: Confirm stays disabled until non-blank. */
  required?: boolean
  defaultValue?: string
}

export interface ConfirmOptions {
  title: string
  description?: React.ReactNode
  /** Defaults to "Confirm". */
  confirmText?: string
  /** Defaults to "Cancel". */
  cancelText?: string
  /** Use the destructive (red) variant for the confirm button. */
  destructive?: boolean
  /** Gate Confirm behind typing an exact match (e.g. a resource name). */
  requireText?: ConfirmTextRequirement
  /** Render a free-text field; the resolved value carries what was typed. */
  input?: ConfirmInputField
}

/** Exported so non-hook modules (e.g. `services/handlers.ts`) can type a `confirm` parameter passed in from a React caller, without importing the hook itself. */
export type ConfirmFn = {
  (options: ConfirmOptions & { input?: undefined }): Promise<boolean>
  (options: ConfirmOptions & { input: ConfirmInputField }): Promise<string | false>
}

type ConfirmResolve = (value: boolean | string) => void

const ConfirmContext = React.createContext<ConfirmFn | null>(null)

interface PendingConfirm extends ConfirmOptions {
  resolve: ConfirmResolve
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = React.useState<PendingConfirm | null>(null)
  const [fieldValue, setFieldValue] = React.useState('')

  const confirm = React.useCallback((options: ConfirmOptions) => {
    return new Promise<boolean | string>((resolve) => {
      setFieldValue(options.input?.defaultValue ?? '')
      setPending({ ...options, resolve })
    })
  }, []) as ConfirmFn

  const handleOpenChange = (open: boolean) => {
    if (!open && pending) {
      pending.resolve(false)
      setPending(null)
    }
  }

  const handleCancel = () => {
    pending?.resolve(false)
    setPending(null)
  }

  const handleConfirm = () => {
    if (!pending) return
    pending.resolve(pending.input ? fieldValue : true)
    setPending(null)
  }

  const fieldId = 'portal-confirm-field'
  const fieldIsRequired = Boolean(pending?.requireText || (pending?.input && pending.input.required !== false))
  const textRequirementMet = !pending?.requireText || fieldValue === pending.requireText.expected
  const inputRequirementMet =
    !pending?.input || pending.input.required === false || fieldValue.trim().length > 0
  const canConfirm = textRequirementMet && inputRequirementMet

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog open={pending !== null} onOpenChange={handleOpenChange}>
        {pending && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{pending.title}</AlertDialogTitle>
              {pending.description != null && (
                <AlertDialogDescription>{pending.description}</AlertDialogDescription>
              )}
            </AlertDialogHeader>
            {(pending.requireText || pending.input) && (
              <div className="px-6 pb-2">
                <Label htmlFor={fieldId}>
                  {pending.requireText?.label ?? pending.input?.label}
                </Label>
                <Input
                  id={fieldId}
                  className="mt-1"
                  autoFocus
                  autoComplete="off"
                  required={fieldIsRequired}
                  aria-required={fieldIsRequired}
                  value={fieldValue}
                  placeholder={pending.requireText?.placeholder ?? pending.input?.placeholder}
                  onChange={(e) => setFieldValue(e.target.value)}
                />
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogAction
                onClick={handleConfirm}
                disabled={!canConfirm}
                className={
                  pending.destructive
                    ? 'portal-btn portal-btn-danger'
                    : 'portal-btn portal-btn-primary'
                }
              >
                {pending.confirmText ?? 'Confirm'}
              </AlertDialogAction>
              <AlertDialogCancel onClick={handleCancel}>
                {pending.cancelText ?? 'Cancel'}
              </AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </ConfirmContext.Provider>
  )
}

export function useConfirm(): ConfirmFn {
  const ctx = React.useContext(ConfirmContext)
  if (!ctx) {
    throw new Error('useConfirm must be used within ConfirmProvider')
  }
  return ctx
}
