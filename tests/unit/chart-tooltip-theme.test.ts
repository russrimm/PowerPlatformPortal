import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(path.resolve(import.meta.dirname, '..', '..', 'src', 'app', 'globals.css'), 'utf8')

function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`)
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('\n}', start))
}

function token(scope: string, name: string): string {
  const match = new RegExp(`--portal-chart-tooltip-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(scope)
  expect(match, name).not.toBeNull()
  return match![1]
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('chart tooltip theme tokens', () => {
  it.each([
    ['light', ':root'],
    ['dark', ':root.dark'],
  ])('keeps tooltip text, label, and item text at WCAG AA contrast in the %s theme', (_theme, selector) => {
    const scope = block(selector)
    const bg = token(scope, 'bg')
    expect(contrast(token(scope, 'text'), bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(token(scope, 'label'), bg)).toBeGreaterThanOrEqual(4.5)
  })

  it('themes the series rows Recharts colors inline, not only the card and label', () => {
    // Recharts gives each <li> its own inline color (black for Pie slices), so the
    // wrapper color never reaches it; the rule must target the item and win over inline.
    const rule = /\.recharts-default-tooltip \.recharts-tooltip-item\s*\{([^}]*)\}/.exec(css)
    expect(rule).not.toBeNull()
    expect(rule![1]).toMatch(/color:\s*var\(--portal-chart-tooltip-text\)\s*!important/)
  })
})
