'use client'

import { UserPlusIcon } from '@heroicons/react/24/outline'
import type { DirectoryUserSearchState } from '@/hooks/useDirectoryUserSearch'
import { forceSignout } from '@/lib/authClient'
import type { DirectoryUser } from '@/lib/directoryUserSearch'
import UserNameWithPresence from '@/components/UserNameWithPresence'

interface DirectoryUserSearchResultsProps {
  state: DirectoryUserSearchState
  onSelect: (user: DirectoryUser) => void
  onRetry: () => void
}

function restartSignIn() {
  void forceSignout({ callbackUrl: `${window.location.pathname}${window.location.search}` })
}

/**
 * Results popover for a people picker backed by `useDirectoryUserSearch`.
 * Searching, no match and failure are separate states: a failed or denied
 * search is an alert with recovery actions, never "No matches".
 */
export default function DirectoryUserSearchResults({ state, onSelect, onRetry }: DirectoryUserSearchResultsProps) {
  if (state.status === 'idle') return null

  return (
    <div className="absolute z-30 mt-1 w-full bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-md shadow-lg max-h-60 overflow-y-auto">
      {state.status === 'searching' && (
        <div role="status" className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
          Searching…
        </div>
      )}
      {state.status === 'no-match' && (
        <div role="status" className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
          No matching users
        </div>
      )}
      {state.status === 'failed' && (
        <div role="alert" className="portal-standard-status-danger m-2 space-y-2 rounded p-2 text-xs wrap-anywhere">
          <p>{state.message}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onRetry} className="portal-btn portal-btn-secondary portal-btn-xs">
              Retry search
            </button>
            {state.signInRequired && (
              <button type="button" onClick={restartSignIn} className="portal-btn portal-btn-primary portal-btn-xs">
                Sign in again
              </button>
            )}
          </div>
        </div>
      )}
      {state.status === 'results' && state.users.map(user => (
        <button
          key={user.id}
          type="button"
          onClick={() => onSelect(user)}
          className="w-full text-left px-3 py-2 hover:bg-gray-100 dark:hover:bg-neutral-700 text-sm flex items-center gap-2"
        >
          <UserPlusIcon aria-hidden="true" className="w-4 h-4 text-blue-500 shrink-0" />
          <div className="min-w-0 flex-1">
            <UserNameWithPresence userId={user.id}>
              <div className="text-gray-900 dark:text-gray-100 truncate">
                {user.displayName || user.userPrincipalName || user.id}
              </div>
            </UserNameWithPresence>
            <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
              {user.mail || user.userPrincipalName}
            </div>
          </div>
        </button>
      ))}
    </div>
  )
}
