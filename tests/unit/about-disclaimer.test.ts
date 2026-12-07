import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { AboutContent, DISCLAIMER_SUMMARY, DisclaimerNotice } from '@/app/components/AboutDisclaimer'
import { PORTAL_README_URL, PORTAL_REPO, PORTAL_SECURITY_URL } from '@/lib/portalRepo'

const source = (...parts: string[]) => readFileSync(path.resolve(import.meta.dirname, '..', '..', 'src', ...parts), 'utf8')

describe('About and disclaimer', () => {
  it('states that the portal is unofficial, as is, and uses delegated permissions, in one place', () => {
    for (const phrase of ['Unofficial community project', 'Not affiliated with, endorsed by, or supported by Microsoft', 'as is under the MIT license', 'delegated Microsoft permissions']) {
      expect(DISCLAIMER_SUMMARY).toContain(phrase)
    }
  })

  it('links the sign-in notice to this repository only, in a new tab without leaking the opener', () => {
    const html = renderToStaticMarkup(createElement(DisclaimerNotice, { className: 'x' }))
    expect(html).toContain(DISCLAIMER_SUMMARY)
    expect(html).toContain(`href="${PORTAL_README_URL}"`)
    expect(html).toContain(`href="${PORTAL_SECURITY_URL}"`)
    expect(PORTAL_README_URL).toContain(PORTAL_REPO)
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(2)
    expect(html).toContain('(opens in a new tab)')
  })

  it('explains trademarks and the license, and links the assets and trademarks page', () => {
    const html = renderToStaticMarkup(createElement(AboutContent))
    expect(html).toContain('trademarks of')
    expect(html).toContain('MIT license')
    expect(html).toContain('no warranty and no support commitment')
    expect(html).toContain('docs/ASSETS-AND-TRADEMARKS.md')
  })

  it('is reachable from the sign-in page and from the signed-in account menu', () => {
    expect(source('app', 'HomeClient.tsx')).toContain('<DisclaimerNotice')
    const menu = source('app', 'components', 'AccountMenu.tsx')
    expect(menu).toContain('About and disclaimer')
    expect(menu).toContain('<AboutDialog')
  })
})
