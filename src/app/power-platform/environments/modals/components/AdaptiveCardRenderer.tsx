'use client'

import React from 'react'

interface AdaptiveCardRendererProps {
  cardPayload: any
}

export default function AdaptiveCardRenderer({ cardPayload }: AdaptiveCardRendererProps) {
  const [isExpanded, setIsExpanded] = React.useState(false)
  const previewButtonClass =
    'inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white shadow-sm hover:bg-slate-800 transition-colors'

  if (!cardPayload || typeof cardPayload !== 'object') {
    return null
  }

  try {
    const cleanPayload = JSON.parse(JSON.stringify(cardPayload))
    const encodedCard = encodeURIComponent(JSON.stringify(cleanPayload, null, 2))
    const visualizerUrl = `https://adaptivecards.io/designer/index.html?card=${encodedCard}`

    return (
      <div className="mb-4 border border-(--portal-standard-border) rounded-lg overflow-hidden">
        <div className="bg-(--portal-standard-surface) px-3 py-2 flex items-center justify-between">
          <h5 className="text-sm font-semibold text-(--portal-standard-text)">
            Adaptive Card Preview
          </h5>
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className={previewButtonClass}
          >
            {isExpanded ? 'Collapse' : 'Expand Preview'}
          </button>
        </div>

        {isExpanded && (
          <div className="bg-(--portal-standard-panel)">
            <iframe
              src={visualizerUrl}
              className="w-full border-0"
              style={{ height: '600px', minHeight: '400px' }}
              title="Adaptive Card Preview"
              sandbox="allow-scripts allow-same-origin"
            />
            <div className="px-3 py-2 bg-(--portal-standard-surface) text-xs text-(--portal-standard-muted) border-t border-(--portal-standard-border)">
              <a
                href={visualizerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-(--portal-standard-text) font-semibold hover:underline"
              >
                Open in full designer ↗
              </a>
            </div>
          </div>
        )}

        {!isExpanded && (
          <div className="px-3 py-2 bg-(--portal-standard-panel) text-sm text-(--portal-standard-muted)">
            Click &quot;Expand Preview&quot; to view the rendered adaptive card
          </div>
        )}
      </div>
    )
  } catch (error) {
    console.error('Failed to render adaptive card:', error)
    return (
      <div className="mb-4 p-3 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-sm text-(--portal-standard-danger-text)">
        Failed to render adaptive card:{' '}
        {error instanceof Error ? error.message : 'Unknown error'}
      </div>
    )
  }
}
