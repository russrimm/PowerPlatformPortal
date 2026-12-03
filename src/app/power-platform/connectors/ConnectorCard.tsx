'use client'

import { useId, useState } from 'react'
import {
  ArrowTopRightOnSquareIcon,
  StarIcon,
} from '@heroicons/react/24/outline'

import {
  DESCRIPTION_CLAMP_CHARS,
  connectorInitials,
  connectorLearnUrl,
  tierKind,
  tierLabel,
  type CatalogConnector,
} from '@/lib/power-platform/connectorCatalog'

const ICON_SIZES = {
  sm: { box: 'h-8 w-8', pixels: 32, text: 'text-xs' },
  md: { box: 'h-12 w-12', pixels: 48, text: 'text-sm' },
} as const

/**
 * Decorative connector icon. The connector's name is always printed next to it, so the image has an
 * empty `alt`. A missing or unreachable icon falls back to a tile with the connector's initials.
 */
export function ConnectorIcon({ connector, size = 'md' }: { connector: CatalogConnector; size?: keyof typeof ICON_SIZES }) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const { box, pixels, text } = ICON_SIZES[size]
  const showImage = Boolean(connector.iconUri) && failedSource !== connector.iconUri

  return (
    <span
      className={`${box} flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-(--portal-standard-border) bg-white`}
      data-connector-icon={showImage ? 'image' : 'initials'}
    >
      {showImage ? (
        // Icons are remote CDN URLs; next/image would proxy every one of 1,600+ icons through this server.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={connector.iconUri}
          alt=""
          width={pixels}
          height={pixels}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-contain p-1"
          onError={() => setFailedSource(connector.iconUri ?? null)}
        />
      ) : (
        <span
          aria-hidden="true"
          className={`${text} font-semibold tracking-tight text-slate-600`}
        >
          {connectorInitials(connector.displayName)}
        </span>
      )}
    </span>
  )
}

export function TierBadge({ tier }: { tier: string }) {
  const kind = tierKind(tier)
  return (
    <span
      className={`portal-standard-status ${kind === 'premium' ? 'portal-standard-status-warning' : 'portal-standard-status-info'}`}
    >
      {kind === 'premium' && <StarIcon aria-hidden="true" className="portal-standard-status-icon" />}
      {tierLabel(tier)}
    </span>
  )
}

function isPreview(connector: CatalogConnector): boolean {
  return connector.releaseTag?.toLowerCase() === 'preview'
}

export function ConnectorCard({ connector }: { connector: CatalogConnector }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const learnUrl = connectorLearnUrl(connector)
  const description = connector.description
  const isLong = (description?.length ?? 0) > DESCRIPTION_CLAMP_CHARS

  return (
    <article aria-labelledby={`${id}-name`} className="portal-card flex h-full min-w-0 flex-col gap-3 rounded-xl border p-4">
      <div className="flex items-start gap-3">
        <ConnectorIcon connector={connector} />
        <div className="min-w-0">
          <h3 id={`${id}-name`} className="break-words text-sm font-semibold leading-snug text-(--portal-standard-text)">
            {connector.displayName}
          </h3>
          <p className="mt-0.5 break-words text-xs text-(--portal-standard-muted)">{connector.publisher}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <TierBadge tier={connector.tier} />
        {isPreview(connector) && <span className="portal-badge portal-badge-plain portal-badge-neutral">Preview</span>}
        {connector.isCustom && <span className="portal-badge portal-badge-plain portal-badge-neutral">Custom</span>}
      </div>

      <div className="min-w-0 flex-1">
        {description ? (
          <>
            <p
              id={`${id}-description`}
              className={`break-words text-sm text-(--portal-standard-muted) ${expanded ? '' : 'line-clamp-3'}`}
            >
              {description}
            </p>
            {isLong && (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={`${id}-description`}
                onClick={() => setExpanded(open => !open)}
                className="mt-1 rounded text-xs font-medium text-(--portal-standard-info-text) underline underline-offset-2"
              >
                {expanded ? 'Show less' : 'Read full description'}
                <span className="sr-only"> of {connector.displayName}</span>
              </button>
            )}
          </>
        ) : (
          <p className="text-sm italic text-(--portal-standard-muted)">No description reported.</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-(--portal-standard-border) pt-3 text-xs">
        <span className="min-w-0 break-all font-mono text-(--portal-standard-muted)">
          <span className="sr-only">Connector name: </span>
          {connector.name}
        </span>
        {learnUrl && (
          <a
            href={learnUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded font-medium text-(--portal-standard-info-text) underline underline-offset-2"
          >
            Learn docs
            <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-3 w-3" />
            <span className="sr-only"> for {connector.displayName} (opens in a new tab)</span>
          </a>
        )}
      </div>
    </article>
  )
}
