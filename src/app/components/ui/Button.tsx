import React from 'react'

// Simple utility function to merge class names
function cn(...classes: (string | undefined | null | false)[]): string {
  return classes.filter(Boolean).join(' ')
}

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link' | 'success'
  size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon'
  loading?: boolean
  loadingText?: string
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', loading = false, loadingText, disabled, children, ...props }, ref) => {
    const variantClass: Record<NonNullable<ButtonProps['variant']>, string> = {
      default:     'portal-btn-secondary',
      primary:     'portal-btn-primary',
      destructive: 'portal-btn-danger',
      outline:     'portal-btn-secondary',
      secondary:   'portal-btn-secondary',
      ghost:       'portal-btn-ghost',
      success:     'portal-btn-success',
      link:        'portal-btn-ghost underline-offset-4 hover:underline',
    }

    const sizeClass: Record<NonNullable<ButtonProps['size']>, string> = {
      default: '',
      xs:      'portal-btn-xs',
      sm:      'portal-btn-sm',
      lg:      'portal-btn-lg',
      icon:    'portal-btn-icon',
    }

    return (
      <button
        className={cn('portal-btn', variantClass[variant], sizeClass[size], className)}
        ref={ref}
        {...props}
        disabled={disabled || loading}
        aria-busy={loading || props['aria-busy']}
      >
        {loading && (
          <svg
            aria-hidden="true"
            focusable="false"
            className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none"
            viewBox="0 0 24 24"
            fill="none"
          >
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
        )}
        {loading && loadingText ? loadingText : children}
      </button>
    )
  }
)

Button.displayName = 'Button'

export { Button }
