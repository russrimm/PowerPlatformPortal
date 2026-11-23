'use client'

import { useCallback, useEffect, useState } from 'react'
import type { BotComponent } from '@/app/api/power-platform/copilot-studio/components/route'
import { fetcher } from '@/lib/apiClient'
import { describeCollectionError } from '@/lib/hooks/useCollection'

// ─── Component type groupings ─────────────────────────────────────────────────
// Official Dataverse botcomponent.componenttype values:
// 0=Topic  1=Skill  2=Bot Variable  3=Bot Entity  4=Dialog
// 5=Trigger  6=Language Understanding  7=Language Generation  8=Dialog Schema
// 9=Topic (V2)  10=Bot Translations (V2)  11=Bot Entity (V2)  12=Bot Variable (V2)
// 13=Skill (V2)  14=Bot File Attachment  15=Custom GPT  16=Knowledge Source
// 17=External Trigger  18=Copilot Settings  19=Test Case
// Source: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/botcomponent

const TYPE_GROUPS: {
  key: string
  label: string
  types: number[]
  icon: string
  color: string
  borderColor: string
  badgeColor: string
}[] = [
  {
    key: 'topics',
    label: 'Topics',
    types: [0, 9],
    icon: '💬',
    color: 'bg-(--portal-standard-info-bg)',
    borderColor: 'border-(--portal-standard-info-text)/30',
    badgeColor: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
  },
  {
    key: 'knowledge',
    label: 'Knowledge',
    types: [16],
    icon: '📚',
    color: 'bg-(--portal-standard-success-bg)',
    borderColor: 'border-(--portal-standard-success-text)/30',
    badgeColor: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  },
  {
    key: 'skills',
    label: 'Skills / Tools',
    types: [1, 13],
    icon: '🔧',
    color: 'bg-portal-accent-violet-bg',
    borderColor: 'border-portal-accent-violet-border',
    badgeColor: 'bg-portal-accent-violet-bg text-portal-accent-violet-fg',
  },
  {
    key: 'variables',
    label: 'Variables',
    types: [2, 12],
    icon: '📦',
    color: 'bg-(--portal-standard-warning-bg)',
    borderColor: 'border-(--portal-standard-warning-text)/30',
    badgeColor: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  },
  {
    key: 'entities',
    label: 'Entities',
    types: [3, 11],
    icon: '🏷️',
    color: 'bg-(--portal-standard-warning-bg)',
    borderColor: 'border-(--portal-standard-warning-text)/30',
    badgeColor: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  },
  {
    key: 'triggers',
    label: 'Triggers',
    types: [5, 17],
    icon: '⚡',
    color: 'bg-(--portal-standard-warning-bg)',
    borderColor: 'border-(--portal-standard-warning-text)/30',
    badgeColor: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  },
  {
    key: 'gpt',
    label: 'Custom GPT',
    types: [15],
    icon: '🤖',
    color: 'bg-pink-50 dark:bg-pink-950/30',
    borderColor: 'border-pink-200 dark:border-pink-800',
    badgeColor: 'bg-pink-100 text-pink-700 dark:bg-pink-900/60 dark:text-pink-300',
  },
  {
    key: 'dialogs',
    label: 'Dialogs',
    types: [4],
    icon: '🗨️',
    color: 'bg-portal-accent-indigo-bg',
    borderColor: 'border-portal-accent-indigo-border',
    badgeColor: 'bg-portal-accent-indigo-bg text-portal-accent-indigo-fg',
  },
  {
    key: 'other',
    label: 'Other',
    types: [6, 7, 8, 10, 14, 18, 19],
    icon: '⚙️',
    color: 'bg-(--portal-standard-surface)',
    borderColor: 'border-(--portal-standard-border)',
    badgeColor: 'bg-(--portal-standard-surface) text-(--portal-standard-muted)',
  },
]

function isToolComponent(item: BotComponent): boolean {
  return item.componenttype === 1 || item.componenttype === 13
}

function isComponentEnabled(item: BotComponent): boolean {
  return item.statecode !== 1 && item.statuscode !== 2
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────
function Skeleton({ className }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-(--portal-standard-surface) ${className ?? ''}`} />
}

// ─── Component item card ──────────────────────────────────────────────────────
function ComponentItem({
  item,
  group,
  toggling,
  onToggleTool,
}: {
  item: BotComponent
  group: (typeof TYPE_GROUPS)[number]
  toggling?: boolean
  onToggleTool?: (item: BotComponent, enabled: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const hasDetail = !!(item.description || item.category || item.language || item.data || item.content)
  const isTool = isToolComponent(item)
  const enabled = isComponentEnabled(item)

  // For Knowledge Source cards, extract contentSourceIcon from the data field.
  // The data field is YAML (not JSON), e.g.:
  //   kind: KnowledgeSourceConfiguration
  //   source:
  //     contentSourceIcon: https://...
  const contentSourceIcon: string | null = (() => {
    if (!item.data) return null
    const match = item.data.match(/contentSourceIcon:\s*(\S+)/)
    const icon = match?.[1]
    return icon && icon.startsWith('http') ? icon : null
  })()

  return (
    <div className={`border rounded-lg overflow-hidden ${group.borderColor}`}>
      <div className={`w-full flex items-center gap-3 px-3 py-2.5 text-left ${group.color} transition-colors`}>
        <button
          type="button"
          disabled={!hasDetail}
          onClick={() => setExpanded((v) => !v)}
          className={`flex flex-1 min-w-0 items-center gap-3 text-left ${
            hasDetail
              ? 'hover:opacity-80 cursor-pointer'
              : 'cursor-default'
          } disabled:cursor-default`}
        >
          {contentSourceIcon && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={contentSourceIcon}
              alt=""
              className="h-10 w-10 object-contain shrink-0"
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
            />
          )}
          <span className="flex-1 text-sm font-medium text-(--portal-standard-text) break-words min-w-0">
            {item.name || '(unnamed)'}
          </span>
          {item.category && (
            <span className="text-xs text-(--portal-standard-muted) hidden sm:block shrink-0">
              {item.category}
            </span>
          )}
          {item.language && (
            <span className="text-xs text-(--portal-standard-muted) shrink-0">{item.language}</span>
          )}
          {hasDetail && (
            <svg
              className={`w-3.5 h-3.5 text-(--portal-standard-muted) shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          )}
        </button>

        {isTool && onToggleTool && (
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            disabled={toggling}
            onClick={() => onToggleTool(item, !enabled)}
            title={enabled ? 'Disable tool' : 'Enable tool'} aria-label={enabled ? 'Disable tool' : 'Enable tool'}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-60 ${
              enabled
                ? 'border-(--portal-standard-success-text) bg-emerald-500'
                : 'border-(--portal-standard-border) bg-(--portal-standard-border)/50'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-5' : 'translate-x-1'}`}
            />
          </button>
        )}

        {isTool && (
          <span className={`hidden sm:inline-flex rounded-full px-2 py-0.5 text-[0.65rem] font-medium ${
            enabled
              ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
              : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
          }`}>
            {toggling ? 'Saving' : enabled ? 'Enabled' : 'Disabled'}
          </span>
        )}
      </div>

      {expanded && hasDetail && (
        <div className="border-t border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-3 space-y-2">
          {item.description && (
            <div>
              <div className="text-[0.65rem] font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-0.5">Description</div>
              <p className="text-xs text-(--portal-standard-muted)">{item.description}</p>
            </div>
          )}
          {item.category && (
            <div>
              <div className="text-[0.65rem] font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-0.5">Category</div>
              <p className="text-xs text-(--portal-standard-muted)">{item.category}</p>
            </div>
          )}
          {item.data && (
            <div>
              <div className="text-[0.65rem] font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-1">Raw data</div>
              <pre className="text-[0.65rem] bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded p-2 overflow-x-auto max-h-40 whitespace-pre-wrap break-all font-mono">
                {(() => {
                  try {
                    return JSON.stringify(JSON.parse(item.data!), null, 2)
                  } catch {
                    return item.data
                  }
                })()}
              </pre>
            </div>
          )}
          {item.content && (
            <div>
              <div className="text-[0.65rem] font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-1">Content</div>
              <pre className="text-[0.65rem] bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded p-2 overflow-x-auto max-h-40 whitespace-pre-wrap break-all font-mono">
                {(() => {
                  try {
                    return JSON.stringify(JSON.parse(item.content!), null, 2)
                  } catch {
                    return item.content
                  }
                })()}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Group section ────────────────────────────────────────────────────────────
function GroupSection({
  group,
  items,
  togglingIds,
  onToggleTool,
}: {
  group: (typeof TYPE_GROUPS)[number]
  items: BotComponent[]
  togglingIds: Set<string>
  onToggleTool: (item: BotComponent, enabled: boolean) => void
}) {
  const [collapsed, setCollapsed] = useState(false)

  return (
    <section className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="flex items-center gap-2 group text-left"
      >
        <h3 className="text-sm font-semibold text-(--portal-standard-text)">{group.label}</h3>
        <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${group.badgeColor}`}>
          {items.length}
        </span>
        <svg
          className={`w-3.5 h-3.5 text-(--portal-standard-muted) ml-auto transition-transform ${collapsed ? '-rotate-90' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {!collapsed && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
          {items.map((item) => (
            <ComponentItem
              key={item.botcomponentid}
              item={item}
              group={group}
              toggling={togglingIds.has(item.botcomponentid)}
              onToggleTool={onToggleTool}
            />
          ))}
        </div>
      )}
    </section>
  )
}

// ─── Main panel ───────────────────────────────────────────────────────────────
interface Props {
  instanceUrl: string
  botId: string
}

export default function AgentComponentsPanel({ instanceUrl, botId }: Props) {
  const [components, setComponents] = useState<BotComponent[]>([])
  // True when the server stopped at its component read limit, so the list below is a subset.
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [toggleError, setToggleError] = useState<string | null>(null)
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!instanceUrl || !botId) return
    setLoading(true)
    setError(null)

    fetcher<{ components?: BotComponent[]; truncated?: boolean; error?: string }>('/api/power-platform/copilot-studio/components', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instanceUrl, botId }),
    })
      .then((data) => {
        if (data.error) throw new Error(data.error)
        setComponents(data.components ?? [])
        setTruncated(data.truncated === true)
      })
      .catch((e: unknown) => setError(describeCollectionError(e, 'agent components').message))
      .finally(() => setLoading(false))
  }, [instanceUrl, botId])

  const toggleTool = useCallback(async (item: BotComponent, enabled: boolean) => {
    setToggleError(null)
    setTogglingIds((current) => new Set(current).add(item.botcomponentid))

    // The row keeps its current state until Dataverse confirms the change, so an unconfirmed write is never shown as done.
    try {
      const res = await fetch('/api/power-platform/copilot-studio/components', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, botId, componentId: item.botcomponentid, enabled }),
      })
      const data = await res.json() as { component?: Pick<BotComponent, 'botcomponentid' | 'statecode' | 'statuscode'>; error?: string }

      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`)

      if (data.component) {
        setComponents((current) => current.map((component) => (
          component.botcomponentid === item.botcomponentid
            ? { ...component, statecode: data.component?.statecode ?? null, statuscode: data.component?.statuscode ?? null }
            : component
        )))
      }
    } catch (e) {
      setToggleError(e instanceof Error ? e.message : 'Failed to update tool state')
    } finally {
      setTogglingIds((current) => {
        const next = new Set(current)
        next.delete(item.botcomponentid)
        return next
      })
    }
  }, [botId, instanceUrl])

  // ─── Loading state ──────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        {/* Summary bar skeleton */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
        {/* Group skeletons */}
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-5 w-32" />
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              {Array.from({ length: 6 }).map((_, j) => (
                <Skeleton key={j} className="h-10" />
              ))}
            </div>
          </div>
        ))}
      </div>
    )
  }

  // ─── Error state ────────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text)">
        <p className="font-semibold">Failed to load components</p>
        <p className="mt-1 opacity-80">{error}</p>
      </div>
    )
  }

  // ─── Empty state ────────────────────────────────────────────────────────────
  if (components.length === 0) {
    return (
      <div className="text-center py-16 text-(--portal-standard-muted)">
        <span className="text-4xl">🤖</span>
        <p className="mt-3 text-sm font-medium">No components found for this agent.</p>
      </div>
    )
  }

  // ─── Filtered components ────────────────────────────────────────────────────
  const q = search.trim().toLowerCase()
  const filtered = q
    ? components.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.description ?? '').toLowerCase().includes(q) ||
          (c.category ?? '').toLowerCase().includes(q)
      )
    : components

  // ─── Summary counts ─────────────────────────────────────────────────────────
  const summaryGroups = TYPE_GROUPS.filter((g) => g.key !== 'other').slice(0, 6)
  const summaryItems = summaryGroups.map((g) => ({
    ...g,
    count: components.filter((c) => g.types.includes(c.componenttype)).length,
  })).filter((g) => g.count > 0)
  const toolComponents = components.filter(isToolComponent)
  const enabledToolCount = toolComponents.filter(isComponentEnabled).length
  const disabledToolCount = toolComponents.length - enabledToolCount

  // ─── Grouped filtered items ─────────────────────────────────────────────────
  const groupedFiltered = TYPE_GROUPS.map((g) => ({
    group: g,
    items: filtered.filter((c) => g.types.includes(c.componenttype)),
  })).filter(({ items }) => items.length > 0)

  return (
    <div className="flex flex-col gap-6">
      {truncated && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-sm">
          This agent has more components than the portal reads at once. The list and counts below show the first {components.length.toLocaleString()} only.
        </div>
      )}
      {/* Summary pills */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {summaryItems.map(({ key, label, count, color, borderColor }) => (
          <div
            key={key}
            className={`portal-card border rounded-xl p-3 flex flex-col gap-1 items-center text-center ${color} ${borderColor}`}
          >
            <span className="text-xl font-bold text-(--portal-standard-text) dark:text-white">{count}</span>
            <span className="text-[0.65rem] text-(--portal-standard-muted)">{label}</span>
          </div>
        ))}
      </div>

      {/* Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-sm flex-1">
          <svg
            className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--portal-standard-muted)"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            aria-label="Filter components"
            type="text"
            placeholder="Filter components…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg text-sm bg-(--portal-standard-panel) border border-(--portal-standard-border) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-(--portal-standard-muted) hover:text-(--portal-standard-muted)"
              aria-label="Clear search"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        {toolComponents.length > 0 && (
          <p className="text-xs text-(--portal-standard-muted)">
            {enabledToolCount} enabled / {disabledToolCount} disabled
          </p>
        )}
      </div>

      {toggleError && (
        <div className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-3 text-sm text-(--portal-standard-danger-text)">
          {toggleError}
        </div>
      )}

      {/* No filter results */}
      {filtered.length === 0 && (
        <p className="text-sm text-(--portal-standard-muted) text-center py-8">
          No components match &ldquo;{search}&rdquo;
        </p>
      )}

      {/* Grouped lists */}
      <div className="flex flex-col gap-8">
        {groupedFiltered.map(({ group, items }) => (
          <GroupSection
            key={group.key}
            group={group}
            items={items}
            togglingIds={togglingIds}
            onToggleTool={toggleTool}
          />
        ))}
      </div>
    </div>
  )
}
