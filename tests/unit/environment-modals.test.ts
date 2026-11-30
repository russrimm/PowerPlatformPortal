import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import AdaptiveCardRenderer from '@/app/power-platform/environments/modals/components/AdaptiveCardRenderer'
import { QuarantineStatusCell } from '@/app/power-platform/environments/modals/components/GptMetadataPanel'

vi.mock('@/components/ui/use-confirm', () => ({ useConfirm: () => vi.fn() }))

describe('Adaptive card display', () => {
  it('shows the card locally and never embeds a third-party frame the CSP would block', () => {
    const markup = renderToStaticMarkup(
      createElement(AdaptiveCardRenderer, { cardPayload: { type: 'AdaptiveCard', version: '1.5', body: [] } }),
    )
    expect(markup).not.toContain('<iframe')
    expect(markup).toContain('Show JSON')
    expect(markup).toContain('href="https://adaptivecards.io/designer/index.html?card=')
    expect(markup).toContain('sends this card&#x27;s JSON in the link')
    expect(markup).toContain('rel="noopener noreferrer"')
  })

  it('does not build a link that is too large to open', () => {
    const body = Array.from({ length: 400 }, (_, index) => ({ type: 'TextBlock', text: `Row ${index} `.repeat(5) }))
    const markup = renderToStaticMarkup(createElement(AdaptiveCardRenderer, { cardPayload: { type: 'AdaptiveCard', body } }))
    expect(markup).not.toContain('adaptivecards.io')
    expect(markup).toContain('too large to open')
  })

  it('renders nothing for a missing card and reports an unreadable one', () => {
    expect(renderToStaticMarkup(createElement(AdaptiveCardRenderer, { cardPayload: null }))).toBe('')
    const circular: Record<string, unknown> = {}
    circular.self = circular
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(renderToStaticMarkup(createElement(AdaptiveCardRenderer, { cardPayload: circular }))).toContain('Failed to read adaptive card')
  })
})

describe('quarantine status cell', () => {
  const render = (status: { isQuarantined: boolean; loading: boolean; unknown?: boolean }) =>
    renderToStaticMarkup(
      createElement(QuarantineStatusCell, {
        botId: 'bot-1',
        quarantineStatuses: { 'bot-1': status },
        quarantineActionLoading: null,
        onQuarantineAction: async () => undefined,
      }),
    )

  it('does not claim an agent is Active when the state could not be read', () => {
    const markup = render({ isQuarantined: false, loading: false, unknown: true })
    expect(markup).toContain('Unknown')
    expect(markup).toContain('Could not read the current quarantine state')
    expect(markup).not.toContain('>Active<')
    expect(markup).not.toContain('aria-pressed')
    expect(markup).not.toContain('success-text')
  })

  it('still shows a confirmed state with its switch', () => {
    const active = render({ isQuarantined: false, loading: false })
    expect(active).toContain('Active')
    expect(active).toContain('aria-pressed="false"')
    const quarantined = render({ isQuarantined: true, loading: false, unknown: false })
    expect(quarantined).toContain('Quarantined')
    expect(quarantined).toContain('aria-pressed="true"')
  })
})
