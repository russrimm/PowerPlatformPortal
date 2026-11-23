'use client'

import React from 'react'
import DataFreshness, { type DataFreshnessProps } from './DataFreshness'

export type PageHeaderAccent =
  | 'purple'
  | 'cyan'
  | 'teal'
  | 'blue'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'slate'

// Accent colors live in globals.css as .portal-accent-<name> variables so each
// header follows the theme (light, dark) from one place; no palette utilities here.
const ACCENT_CLASSES: Record<PageHeaderAccent, string> = {
  purple: 'portal-accent-purple',
  cyan: 'portal-accent-cyan',
  teal: 'portal-accent-teal',
  blue: 'portal-accent-blue',
  emerald: 'portal-accent-emerald',
  amber: 'portal-accent-amber',
  rose: 'portal-accent-rose',
  slate: 'portal-accent-slate',
}
type PageHeaderIcon = React.ComponentType<{ className?: string }> | React.ReactElement<{ className?: string }>

const FORWARD_REF_TYPE = Symbol.for('react.forward_ref')
const MEMO_TYPE = Symbol.for('react.memo')

function isIconComponent(icon: PageHeaderIcon | undefined): icon is React.ComponentType<{ className?: string }> {
  if (typeof icon === 'function') return true
  if (typeof icon !== 'object' || icon === null) return false
  const tag = (icon as { $$typeof?: symbol }).$$typeof
  return tag === FORWARD_REF_TYPE || tag === MEMO_TYPE
}

interface PageHeaderProps {
  /** Optional small eyebrow label above the title (e.g. "Power Platform"). */
  eyebrow?: string
  /** Main page title. */
  title: string
  /** Optional one-line description shown under the title; inline markup such as links or `<code>` is allowed. */
  description?: React.ReactNode
  /**
   * Optional Heroicon-style component rendered inside the accent tile.
   * Accepts either a bare component reference (for client-component
   * callers) or an already-rendered element such as `<HeartIcon />` — an
   * async Server Component must pass the latter, since a bare component
   * reference cannot cross the Server/Client serialization boundary.
   */
  icon?: PageHeaderIcon
  /** Accent color family for the icon tile + eyebrow. Defaults to cyan. */
  accent?: PageHeaderAccent
  /** Right-side action area (e.g. primary button). */
  actions?: React.ReactNode
  /** Extra classes for the outer wrapper (e.g. spacing overrides). */
  className?: string
  /** Tenant, subscription, or environment the page's data belongs to. */
  scope?: React.ReactNode
  /**
   * When the displayed data was retrieved. Omit for pages without fetched data;
   * pass `null` while nothing has loaded yet.
   */
  updatedAt?: DataFreshnessProps['updatedAt']
  /** Marks the displayed data as older than the latest failed refresh. */
  stale?: boolean
  /** Performs a real refetch; rendered as the standard Refresh button. */
  onRefresh?: DataFreshnessProps['onRefresh']
  refreshing?: boolean
  /**
   * 'actions' renders the scope/freshness line beside the actions instead of
   * under the title, for layouts with a fixed vertical budget.
   */
  freshnessPlacement?: 'below' | 'actions'
}

export default function PageHeader({
  eyebrow,
  title,
  description,
  icon,
  accent = 'cyan',
  actions,
  className,
  scope,
  updatedAt,
  stale,
  onRefresh,
  refreshing,
  freshnessPlacement = 'below',
}: PageHeaderProps) {
  const accentClass = ACCENT_CLASSES[accent]
  const iconClassName = 'h-5 w-5 portal-accent-text'
  let renderedIcon: React.ReactNode = null
  if (isIconComponent(icon)) {
    renderedIcon = React.createElement(icon, { className: iconClassName })
  } else if (React.isValidElement<{ className?: string }>(icon)) {
    renderedIcon = React.cloneElement(icon, {
      className: `${iconClassName} ${icon.props.className ?? ''}`.trim(),
    })
  } else if (icon) {
    // On client-side navigation, React Flight can deliver a server-rendered
    // element prop as a lazy node rather than an element. It must be rendered
    // as a child; treating it as a component type throws React error #306.
    renderedIcon = (
      <span className="flex portal-accent-text [&>svg]:h-5 [&>svg]:w-5">
        {icon as React.ReactNode}
      </span>
    )
  }
  const freshness = (
    <DataFreshness
      className={freshnessPlacement === 'below' ? 'mt-1.5' : undefined}
      scope={scope}
      updatedAt={updatedAt}
      stale={stale}
      onRefresh={onRefresh}
      refreshing={refreshing}
    />
  )

  return (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-3 mb-4 ${accentClass} ${className ?? ''}`}
    >
      <div className="flex flex-1 basis-64 items-center gap-3 min-w-0">
        {renderedIcon ? (
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border portal-accent-tile`}
          >
            {renderedIcon}
          </div>
        ) : null}
        <div className="min-w-0">
          {eyebrow ? (
            <p className="text-xs uppercase tracking-[0.2em] portal-accent-text">
              {eyebrow}
            </p>
          ) : null}
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100 wrap-anywhere">
            {title}
          </h1>
          {description ? (
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400 wrap-anywhere">
              {description}
            </p>
          ) : null}
          {freshnessPlacement === 'below' ? freshness : null}
        </div>
      </div>
      {actions || freshnessPlacement === 'actions' ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 [&>*]:max-w-full [&>*]:whitespace-normal [&>*]:wrap-anywhere">
          {freshnessPlacement === 'actions' ? freshness : null}
          {actions}
        </div>
      ) : null}
    </div>
  )
}
