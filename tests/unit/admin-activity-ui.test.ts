import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import AdminActivityClient from '@/app/power-platform/governance/admin-activity/AdminActivityClient'
import AlertsClient from '@/app/power-platform/governance/alerts/AlertsClient'
import PosturePanel from '@/app/power-platform/PosturePanel'
import { ConfirmProvider } from '@/components/ui/use-confirm'

describe('admin activity page', () => {
  it('renders its filters, loading table, and change freeze form before data arrives', () => {
    const markup = renderToStaticMarkup(
      createElement(ConfirmProvider, null, createElement(AdminActivityClient)),
    )
    expect(markup).toContain('Admin activity')
    expect(markup).toContain('id="activity-range"')
    expect(markup).toContain('Before an incident')
    expect(markup).toContain('aria-label="Declare a change freeze window"')
    expect(markup).toContain('Windows do not block anyone')
  })
})

describe('alerts page and posture panel', () => {
  it('renders the alerts page in its loading state', () => {
    const markup = renderToStaticMarkup(createElement(AlertsClient))
    expect(markup).toContain('Alerts')
    expect(markup).toContain('Loading alert settings')
  })

  it('renders the posture panel with an accessible loading state and refresh control', () => {
    const markup = renderToStaticMarkup(createElement(PosturePanel))
    expect(markup).toContain('aria-labelledby="posture-heading"')
    expect(markup).toContain('Loading tenant posture')
    expect(markup).toContain('Refresh')
  })
})
