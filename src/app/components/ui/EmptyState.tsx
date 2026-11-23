import React from 'react'

interface EmptyStateProps {
  title: string
  /** Plain text or inline markup (for example a link to the native portal). */
  description: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  action?: {
    label: string
    onClick: () => void
  }
  /** Optional compact mode for inline-table use */
  compact?: boolean
  /** Heading level for the title so it nests under the page's own headings. Defaults to 3. */
  headingLevel?: 2 | 3 | 4
  className?: string
}

export const EmptyState: React.FC<EmptyStateProps> = ({ 
  title, 
  description, 
  icon: Icon, 
  action,
  compact = false,
  headingLevel = 3,
  className = ''
}) => {
  const Heading = `h${headingLevel}` as const
  return (
    <div className={`text-center ${compact ? 'py-8' : 'py-12'} px-4 rounded-lg border border-gray-200 dark:border-neutral-800 bg-gray-50/50 dark:bg-neutral-900/30 ${className}`}>
      {Icon && (
        <div className="flex items-center justify-center w-12 h-12 rounded-full bg-gray-100 dark:bg-neutral-800 mx-auto mb-4" aria-hidden="true">
          <Icon className="h-6 w-6 text-gray-400 dark:text-gray-500" />
        </div>
      )}
      <Heading className={`${compact ? 'text-base' : 'text-lg'} font-medium text-gray-900 dark:text-gray-100 mb-1 wrap-anywhere`}>
        {title}
      </Heading>
      <div className="text-sm text-gray-500 dark:text-gray-400 mb-4 max-w-sm mx-auto wrap-anywhere">
        {description}
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="portal-btn portal-btn-primary portal-btn-sm"
        >
          {action.label}
        </button>
      )}
    </div>
  )
}

export default EmptyState
