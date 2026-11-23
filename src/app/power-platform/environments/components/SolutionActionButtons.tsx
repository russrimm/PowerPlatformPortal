'use client'

import { useState } from 'react'

export type SourceAppAction = 'keep' | 'quarantine' | 'delete'

export interface SolutionTargetEnvironment {
  orgUrl: string
  displayName: string
}

interface SolutionActionButtonsProps {
  /** Unique key for this solution, used to scope DOM ids. */
  solutionKey: string
  isExporting: boolean
  exportProgress: number
  exportMenuOpen: boolean
  isAnalyzing: boolean
  targetEnvironments: SolutionTargetEnvironment[]
  onToggleExportMenu: () => void
  onCloseExportMenu: () => void
  onDeploy: (targetEnvironmentOrgUrl: string, sourceAppAction: SourceAppAction) => void
  onHistory: () => void
  onAnalyze: () => void
  onAlm: () => void
  onDelete: () => void
  className?: string
}

/**
 * Deploy / History / AI Analyze / ALM / Delete controls for a single solution.
 * Shared by the solutions list (one instance per row) and the solution details
 * page (a single instance for the solution being viewed).
 */
export default function SolutionActionButtons({
  solutionKey,
  isExporting,
  exportProgress,
  exportMenuOpen,
  isAnalyzing,
  targetEnvironments,
  onToggleExportMenu,
  onCloseExportMenu,
  onDeploy,
  onHistory,
  onAnalyze,
  onAlm,
  onDelete,
  className = 'flex flex-wrap gap-2',
}: SolutionActionButtonsProps) {
  const [deployTarget, setDeployTarget] = useState('')
  const [sourceAppAction, setSourceAppAction] = useState<SourceAppAction>('keep')

  const toggleExportMenu = () => {
    if (isExporting) return
    onToggleExportMenu()
  }

  return (
    <div className={className}>
      <div className="flex flex-col gap-1">
        {/* Export Choice Trigger */}
        <button
          type="button"
          onClick={toggleExportMenu}
          disabled={isExporting}
          aria-expanded={exportMenuOpen}
          className="relative px-2 py-1 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-50 disabled:cursor-not-allowed transition-colors overflow-hidden"
          title="Deploy solution"
        >
          {isExporting && (
            <span
              className="absolute inset-0 bg-(--portal-standard-info-text)/20 transition-all duration-300"
              style={{ width: `${exportProgress}%` }}
            ></span>
          )}
          {isExporting ? (
            <span className="relative flex items-center gap-1">
              <svg className="animate-spin h-3 w-3" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              {exportProgress}%
            </span>
          ) : (
            <span className="relative flex items-center gap-1">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-3 h-3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v12m0 0l-4.5-4.5M12 16.5l4.5-4.5M3.75 19.5h16.5" />
              </svg>
              Deploy
            </span>
          )}
        </button>

        {/* Deploy target environment picker */}
        {exportMenuOpen && !isExporting && (
          <div className="mt-2 w-72 max-w-[70vw] rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) shadow-lg p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-(--portal-standard-text)">Select target environment</div>
              <button
                type="button"
                className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) transition-colors"
                onClick={onCloseExportMenu}
                aria-label="Close"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            {targetEnvironments.length === 0 ? (
              <div className="text-xs text-(--portal-standard-muted)">No other environments available.</div>
            ) : (
              <>
                <select
                  className="w-full px-2 py-1.5 text-xs rounded border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                  value={deployTarget}
                  onChange={(e) => setDeployTarget(e.target.value)}
                  aria-label="Target environment"
                >
                  <option value="" disabled>— Choose environment —</option>
                  {targetEnvironments.map((env) => (
                    <option key={env.orgUrl} value={env.orgUrl}>
                      {env.displayName}
                    </option>
                  ))}
                </select>
                {deployTarget && (
                  <div className="text-[10px] text-(--portal-standard-muted) truncate" title={deployTarget}>
                    {deployTarget}
                  </div>
                )}
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-(--portal-standard-text)" htmlFor={`source-app-action-${solutionKey}`}>
                    Source app after migration
                  </label>
                  <select
                    id={`source-app-action-${solutionKey}`}
                    className="w-full px-2 py-1.5 text-xs rounded border border-(--portal-standard-border) bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                    value={sourceAppAction}
                    onChange={(e) => setSourceAppAction(e.target.value as SourceAppAction)}
                    aria-label="Source app action"
                  >
                    <option value="keep">Keep</option>
                    <option value="quarantine">Quarantine</option>
                    <option value="delete">Delete</option>
                  </select>
                </div>
                <button
                  type="button"
                  disabled={!deployTarget}
                  onClick={() => {
                    if (!deployTarget) return
                    onCloseExportMenu()
                    onDeploy(deployTarget, sourceAppAction)
                  }}
                  className="w-full px-2 py-1.5 text-xs font-semibold rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) bg-(--portal-standard-info-bg) hover:bg-(--portal-standard-info-bg) disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-3 h-3">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v12m0 0l-4.5-4.5M12 16.5l4.5-4.5M3.75 19.5h16.5" />
                  </svg>
                  Deploy
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Solution History Button */}
      <button
        type="button"
        onClick={onHistory}
        className="relative px-2 py-1 text-xs rounded border border-gray-500 text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 transition-colors"
        title="View solution history"
      >
        <span className="flex items-center gap-1">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-3 h-3">
            <path fillRule="evenodd" d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25zM12.75 6a.75.75 0 00-1.5 0v6c0 .414.336.75.75.75h4.5a.75.75 0 000-1.5h-3.75V6z" clipRule="evenodd" />
          </svg>
          History
        </span>
      </button>

      {/* AI Analyze Unmanaged Button */}
      <button
        type="button"
        onClick={onAnalyze}
        disabled={isAnalyzing}
        className="relative px-2 py-1 text-xs rounded border border-portal-accent-purple-border text-portal-accent-purple-fg hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        title="AI Analyze unmanaged solution"
      >
        {isAnalyzing ? (
          <span className="flex items-center gap-1">
            <svg className="animate-spin h-3 w-3" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            Analyzing...
          </span>
        ) : (
          <span className="flex items-center gap-1">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-3 h-3">
              <path d="M11.25 4.533A9.707 9.707 0 006 3a9.735 9.735 0 00-3.25.555.75.75 0 00-.5.707v14.25a.75.75 0 001 .707A8.237 8.237 0 016 18.75c1.995 0 3.823.707 5.25 1.886V4.533zM12.75 20.636A8.214 8.214 0 0118 18.75c.966 0 1.89.166 2.75.47a.75.75 0 001-.708V4.262a.75.75 0 00-.5-.707A9.735 9.735 0 0018 3a9.707 9.707 0 00-5.25 1.533v16.103z" />
            </svg>
            AI Analyze
          </span>
        )}
      </button>

      {/* ALM Button */}
      <button
        type="button"
        onClick={onAlm}
        className="relative px-2 py-1 text-xs rounded border border-(--portal-standard-success-text) text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg) transition-colors"
        title="Solution lifecycle management (import, clone, upgrade, promote)"
      >
        <span className="flex items-center gap-1">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-3 h-3">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
          </svg>
          ALM
        </span>
      </button>

      {/* Delete Button */}
      <button
        type="button"
        onClick={onDelete}
        className="relative px-2 py-1 text-xs rounded border border-(--portal-standard-danger-text) text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) transition-colors"
        title="Permanently delete this solution from the environment"
      >
        <span className="flex items-center gap-1">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-3 h-3">
            <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
          </svg>
          Delete
        </span>
      </button>
    </div>
  )
}
