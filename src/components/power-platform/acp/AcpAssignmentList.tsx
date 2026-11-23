'use client'

import { useState } from 'react'
import { BuildingOffice2Icon, RectangleGroupIcon, ServerIcon } from '@heroicons/react/24/outline'

import { canRemoveAssignment, getRemovalBlockedReason, getRemovalWarning } from './assignmentApi'
import type { AcpAssignment } from './types'

interface AcpAssignmentListProps {
  assignments: AcpAssignment[]
  /** Optional environment id → display name map so environment scopes read nicely. */
  environmentNames?: Map<string, string>
  emptyMessage?: string
  /**
   * When provided, each environment-group assignment gets an inline remove
   * control. Should reject with a message when the removal fails. Scopes the
   * Power Platform API cannot unassign show the reason instead of a control.
   */
  onRemove?: (assignment: AcpAssignment) => Promise<void>
  /**
   * When provided, environment and environment-group assignments get a control
   * that removes the ConnectorManagement rule set (rather than the assignment).
   */
  onRemoveAcp?: (assignment: AcpAssignment) => void
}

const SCOPE_META: Record<
  AcpAssignment['scopeType'],
  { label: string; icon: typeof ServerIcon; className: string }
> = {
  EnvironmentGroup: {
    label: 'Environment group',
    icon: RectangleGroupIcon,
    className:
      'bg-portal-accent-indigo-bg text-portal-accent-indigo-fg border-portal-accent-indigo-border',
  },
  Environment: {
    label: 'Environment',
    icon: ServerIcon,
    className:
      'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 border-blue-200 dark:border-blue-700',
  },
  Tenant: {
    label: 'Tenant',
    icon: BuildingOffice2Icon,
    className:
      'bg-portal-accent-purple-bg text-portal-accent-purple-fg border-portal-accent-purple-border',
  },
  Unknown: {
    label: 'Scope',
    icon: ServerIcon,
    className:
      'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300 border-gray-200 dark:border-gray-700',
  },
}

/**
 * Lists where an ACP policy is enforced. Every environment in an assigned group
 * inherits the policy and stays in sync with it.
 */
export default function AcpAssignmentList({
  assignments,
  environmentNames,
  emptyMessage = 'This policy is not assigned to any environment or environment group, so it is not enforced anywhere.',
  onRemove,
  onRemoveAcp,
}: AcpAssignmentListProps) {
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [removingKey, setRemovingKey] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const handleRemove = async (key: string, assignment: AcpAssignment) => {
    if (!onRemove) return
    setRemovingKey(key)
    setRemoveError(null)
    try {
      await onRemove(assignment)
      setConfirmKey(null)
    } catch (err) {
      setRemoveError(err instanceof Error ? err.message : 'Remove failed')
    } finally {
      setRemovingKey(null)
    }
  }

  if (assignments.length === 0) {
    return (
      <p className="text-sm text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded px-3 py-2">
        {emptyMessage}
      </p>
    )
  }

  return (
    <>
      {removeError && (
        <p
          role="alert"
          className="mb-2 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded px-3 py-2"
        >
          {removeError}
        </p>
      )}
      <ul className="space-y-2">
        {assignments.map((assignment, index) => {
          const meta = SCOPE_META[assignment.scopeType] ?? SCOPE_META.Unknown
          const Icon = meta.icon
          const resolvedName =
            assignment.scopeName ??
            (assignment.scopeId ? environmentNames?.get(assignment.scopeId.toLowerCase()) : undefined)
          const isExcluded = (assignment.behaviorType ?? '').toLowerCase() === 'exclude'
          const key = `${assignment.scopeId ?? 'scope'}-${index}`
          const scopeLabel = resolvedName ?? assignment.scopeId ?? meta.label
          const removable = !!onRemove && canRemoveAssignment(assignment)
          const blockedReason = onRemove && !removable ? getRemovalBlockedReason(assignment) : null
          const isConfirming = confirmKey === key
          const isRemoving = removingKey === key
          const removalWarning = isConfirming ? getRemovalWarning(assignment) : null

          return (
            <li
              key={key}
              className="flex items-start gap-3 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2"
            >
              <span className={`mt-0.5 inline-flex rounded p-1.5 border ${meta.className}`}>
                <Icon className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                  {scopeLabel}
                </p>
                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                  {meta.label}
                  {assignment.scopeId && resolvedName ? ` • ${assignment.scopeId}` : ''}
                </p>
                {blockedReason && (
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                    {blockedReason}
                  </p>
                )}
                {removalWarning && (
                  <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                    {removalWarning}
                  </p>
                )}
              </div>
              {assignment.behaviorType && (
                <span
                  className={`shrink-0 text-xs px-2 py-0.5 rounded-full font-medium ${
                    isExcluded
                      ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                      : 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'
                  }`}
                >
                  {assignment.behaviorType}
                </span>
              )}
              {onRemoveAcp &&
                (assignment.scopeType === 'Environment' || assignment.scopeType === 'EnvironmentGroup') &&
                assignment.scopeId && (
                  <button
                    type="button"
                    onClick={() => onRemoveAcp(assignment)}
                    className="shrink-0 text-xs px-2 py-1 rounded border border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-900/30"
                  >
                    {assignment.scopeType === 'EnvironmentGroup' ? 'Remove ACP from group…' : 'Remove ACP…'}
                    <span className="sr-only">
                      {assignment.scopeType === 'EnvironmentGroup'
                        ? ` ${scopeLabel} and its environments`
                        : ` from ${scopeLabel}`}
                    </span>
                  </button>
                )}
              {removable &&
                (isConfirming ? (
                  <span className="shrink-0 flex items-center gap-2">
                    <span className="text-xs text-red-700 dark:text-red-300">Remove?</span>
                    <button
                      type="button"
                      disabled={isRemoving}
                      onClick={() => handleRemove(key, assignment)}
                      className="text-xs px-2 py-1 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
                    >
                      {isRemoving ? 'Removing…' : 'Yes, remove'}
                    </button>
                    <button
                      type="button"
                      disabled={isRemoving}
                      onClick={() => {
                        setConfirmKey(null)
                        setRemoveError(null)
                      }}
                      className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmKey(key)
                      setRemoveError(null)
                    }}
                    className="shrink-0 text-xs px-2 py-1 rounded border border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-900/30"
                  >
                    Remove<span className="sr-only"> assignment to {scopeLabel}</span>
                  </button>
                ))}
            </li>
          )
        })}
      </ul>
    </>
  )
}
