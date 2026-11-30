'use client'

import React from 'react'

interface AdaptiveCardRendererProps {
  cardPayload: any
}

// Longer links are commonly rejected by servers and proxies.
const MAX_DESIGNER_URL_LENGTH = 8000

export default function AdaptiveCardRenderer({ cardPayload }: AdaptiveCardRendererProps) {
  const [isExpanded, setIsExpanded] = React.useState(false)
  const jsonId = React.useId()
  const previewButtonClass =
    'inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white shadow-sm hover:bg-slate-800 transition-colors'

  // The card is shown as JSON on this page. Embedding adaptivecards.io is not an
  // option: the portal's Content-Security-Policy blocks third-party frames, and
  // putting card content in a third-party URL discloses it, so the designer is
  // an explicit link instead.
  const card = React.useMemo(() => {
    if (!cardPayload || typeof cardPayload !== 'object') return null
    try {
      const json = JSON.stringify(cardPayload, null, 2)
      const designerUrl = `https://adaptivecards.io/designer/index.html?card=${encodeURIComponent(json)}`
      return { json, designerUrl: designerUrl.length <= MAX_DESIGNER_URL_LENGTH ? designerUrl : null }
    } catch (error) {
      console.error('Failed to read adaptive card:', error)
      return { error: error instanceof Error ? error.message : 'Unknown error' }
    }
  }, [cardPayload])

  if (!card) return null

  if ('error' in card) {
    return (
      <div className="mb-4 p-3 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-sm text-(--portal-standard-danger-text)">
        Failed to read adaptive card: {card.error}
      </div>
    )
  }

  return (
    <div className="mb-4 border border-(--portal-standard-border) rounded-lg overflow-hidden">
      <div className="bg-(--portal-standard-surface) px-3 py-2 flex items-center justify-between">
        <h5 className="text-sm font-semibold text-(--portal-standard-text)">
          Adaptive Card
        </h5>
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          aria-controls={jsonId}
          className={previewButtonClass}
        >
          {isExpanded ? 'Hide JSON' : 'Show JSON'}
        </button>
      </div>

      {isExpanded && (
        <pre
          id={jsonId}
          tabIndex={0}
          aria-label="Adaptive card JSON"
          className="max-h-96 overflow-auto px-3 py-2 bg-(--portal-standard-panel) text-xs text-(--portal-standard-text) border-t border-(--portal-standard-border)"
        >
          {card.json}
        </pre>
      )}

      <div className="px-3 py-2 bg-(--portal-standard-panel) text-xs text-(--portal-standard-muted) border-t border-(--portal-standard-border)">
        {card.designerUrl ? (
          <>
            <a
              href={card.designerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-(--portal-standard-text) font-semibold hover:underline"
            >
              Open in the Adaptive Cards designer ↗
            </a>
            {' '}
            Opens adaptivecards.io and sends this card&apos;s JSON in the link.
          </>
        ) : (
          'This card is too large to open in the Adaptive Cards designer by link. Copy the JSON instead.'
        )}
      </div>
    </div>
  )
}
