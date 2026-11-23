'use client'

import { useEffect, useState } from 'react'
import { ArrowRightIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

import {
  type PowerPlatformEnvironment,
  type SecurityRole,
  environmentInstanceUrl,
  environmentKey,
  environmentLabel,
  readError,
} from '../types'

interface CopyResult {
  targetRole: { roleId: string; name: string }
  created: boolean
  sourcePrivilegeCount: number
  copiedPrivilegeCount: number
  skippedPrivileges: string[]
}

interface CopyRoleModalProps {
  role: SecurityRole | null
  sourceInstanceUrl: string | null
  sourceEnvironmentLabel: string
  environments: PowerPlatformEnvironment[]
  isOpen: boolean
  onClose: () => void
}

export default function CopyRoleModal({
  role,
  sourceInstanceUrl,
  sourceEnvironmentLabel,
  environments,
  isOpen,
  onClose,
}: CopyRoleModalProps) {
  const [targetKey, setTargetKey] = useState('')
  const [targetName, setTargetName] = useState('')
  const [conflictBehavior, setConflictBehavior] = useState<'create' | 'overwrite'>('create')
  const [copying, setCopying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<CopyResult | null>(null)

  const targets = environments.filter(
    (env) => environmentInstanceUrl(env) && environmentInstanceUrl(env) !== sourceInstanceUrl,
  )

  useEffect(() => {
    if (isOpen) {
      setTargetKey(targets[0] ? environmentKey(targets[0]) : '')
      setTargetName(role?.name ?? '')
      setConflictBehavior('create')
      setError(null)
      setResult(null)
    }
    // Re-seed defaults each time the modal opens for a role.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, role])

  if (!isOpen || !role) return null

  const targetEnv = targets.find((env) => environmentKey(env) === targetKey)
  const targetInstanceUrl = targetEnv ? environmentInstanceUrl(targetEnv) : undefined

  const copy = async () => {
    if (!sourceInstanceUrl || !targetInstanceUrl) return
    setCopying(true)
    setError(null)
    setResult(null)
    try {
      const res = await fetch('/api/power-platform/dataverse/security-roles/copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceInstanceUrl,
          sourceRoleId: role.roleId,
          targetInstanceUrl,
          targetRoleName: targetName.trim() || undefined,
          conflictBehavior,
        }),
      })
      if (!res.ok) {
        setError(await readError(res, 'Failed to copy the security role'))
        return
      }
      setResult((await res.json()) as CopyResult)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to copy the security role')
    } finally {
      setCopying(false)
    }
  }

  return (
    <Dialog open={isOpen && !!role} onOpenChange={(open) => { if (!open && !copying) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="portal-card w-full max-w-2xl max-h-[90vh] overflow-y-auto"
        onEscapeKeyDown={(event) => { if (copying) event.preventDefault() }}
        onInteractOutside={(event) => { if (copying) event.preventDefault() }}
      >
        <div className="flex items-start justify-between p-5 border-b border-(--portal-standard-border)">
          <div>
            <DialogTitle
              className="text-lg font-semibold text-(--portal-standard-text) dark:text-white"
            >
              Copy security role
            </DialogTitle>
            <DialogDescription className="text-xs text-(--portal-standard-muted) mt-0.5">
              Copies the role definition and its table privileges to another environment.
            </DialogDescription>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={copying}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-text) disabled:opacity-50"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center gap-3 text-sm">
            <div className="flex-1 rounded border border-(--portal-standard-border) p-3">
              <div className="text-xs text-(--portal-standard-muted)">Source</div>
              <div className="font-medium text-(--portal-standard-text) dark:text-white">{role.name}</div>
              <div className="text-xs text-(--portal-standard-muted)">
                {sourceEnvironmentLabel}
              </div>
            </div>
            <ArrowRightIcon className="h-5 w-5 text-(--portal-standard-muted) shrink-0" />
            <div className="flex-1 rounded border border-(--portal-standard-border) p-3">
              <div className="text-xs text-(--portal-standard-muted)">Target</div>
              <div className="font-medium text-(--portal-standard-text) dark:text-white truncate">
                {targetName.trim() || role.name}
              </div>
              <div className="text-xs text-(--portal-standard-muted) truncate">
                {targetEnv ? environmentLabel(targetEnv) : 'Select an environment'}
              </div>
            </div>
          </div>

          {targets.length === 0 ? (
            <div className="bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded p-3">
              <p className="text-sm text-(--portal-standard-warning-text)">
                No other Dataverse environment is available to copy into.
              </p>
            </div>
          ) : (
            <>
              <div>
                <label
                  htmlFor="copy-target-env"
                  className="block text-xs font-medium text-(--portal-standard-text) mb-1"
                >
                  Target environment
                </label>
                <select
                  id="copy-target-env"
                  value={targetKey}
                  onChange={(e) => setTargetKey(e.target.value)}
                  className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                >
                  {targets.map((env) => (
                    <option key={environmentKey(env)} value={environmentKey(env)}>
                      {environmentLabel(env)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="copy-target-name"
                  className="block text-xs font-medium text-(--portal-standard-text) mb-1"
                >
                  Role name in the target environment
                </label>
                <input
                  id="copy-target-name"
                  type="text"
                  value={targetName}
                  maxLength={100}
                  onChange={(e) => setTargetName(e.target.value)}
                  className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                />
              </div>

              <div>
                <label
                  htmlFor="copy-conflict"
                  className="block text-xs font-medium text-(--portal-standard-text) mb-1"
                >
                  If a role with that name already exists
                </label>
                <select
                  id="copy-conflict"
                  value={conflictBehavior}
                  onChange={(e) => setConflictBehavior(e.target.value as 'create' | 'overwrite')}
                  className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                >
                  <option value="create">Stop and report a conflict</option>
                  <option value="overwrite">Replace its privileges with the source role</option>
                </select>
              </div>
            </>
          )}

          {error && (
            <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
              <p className="text-sm text-(--portal-standard-danger-text)">{error}</p>
            </div>
          )}

          {result && (
            <div role="status" className="bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded p-3 space-y-1">
              <p className="text-sm text-(--portal-standard-success-text)">
                {result.created ? 'Created' : 'Updated'} “{result.targetRole.name}” with{' '}
                {result.copiedPrivilegeCount} of {result.sourcePrivilegeCount} privilege(s).
              </p>
              {result.skippedPrivileges.length > 0 && (
                <details className="text-xs text-(--portal-standard-success-text)">
                  <summary className="cursor-pointer">
                    {result.skippedPrivileges.length} privilege(s) do not exist in the target
                    environment
                  </summary>
                  <ul className="mt-1 max-h-40 overflow-y-auto font-mono">
                    {result.skippedPrivileges.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 p-5 border-t border-(--portal-standard-border)">
          <button
            type="button"
            onClick={onClose}
            disabled={copying}
            className="px-3 py-2 text-sm rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
          >
            {result ? 'Done' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={copy}
            disabled={copying || !targetInstanceUrl || result !== null}
            className="px-3 py-2 text-sm rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
          >
            {copying ? 'Copying…' : 'Copy role'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
