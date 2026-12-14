import { scanFormula, type FormulaFacts } from './formula'

/**
 * Color parsing and WCAG 2.x contrast math for hard-coded Power Fx colors.
 *
 * Only a formula that is exactly one color literal is parsed: `RGBA(...)` with
 * numeric arguments, `ColorValue("#RRGGBB[AA]")`, or `Color.Name` for a name in
 * the built-in table below. Anything else (variables, named formulas, theme
 * references, ColorFade) is "not a literal" and never guessed.
 */

export interface Rgba {
  r: number
  g: number
  b: number
  /** 0 to 1. */
  a: number
}

/** Common entries of the Power Fx `Color` enumeration (CSS color names). */
const NAMED_COLORS: Record<string, string> = {
  aliceblue: '#F0F8FF', antiquewhite: '#FAEBD7', aqua: '#00FFFF', azure: '#F0FFFF', beige: '#F5F5DC',
  black: '#000000', blue: '#0000FF', brown: '#A52A2A', coral: '#FF7F50', crimson: '#DC143C',
  cyan: '#00FFFF', darkblue: '#00008B', darkgray: '#A9A9A9', darkgreen: '#006400', darkred: '#8B0000',
  gold: '#FFD700', gray: '#808080', green: '#008000', grey: '#808080', indigo: '#4B0082',
  ivory: '#FFFFF0', khaki: '#F0E68C', lavender: '#E6E6FA', lightblue: '#ADD8E6', lightgray: '#D3D3D3',
  lightgreen: '#90EE90', lightyellow: '#FFFFE0', lime: '#00FF00', magenta: '#FF00FF', maroon: '#800000',
  navy: '#000080', olive: '#808000', orange: '#FFA500', pink: '#FFC0CB', purple: '#800080',
  red: '#FF0000', salmon: '#FA8072', silver: '#C0C0C0', teal: '#008080', tomato: '#FF6347',
  white: '#FFFFFF', whitesmoke: '#F5F5F5', yellow: '#FFFF00',
}

export function parseHex(value: string): Rgba | null {
  const match = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(value.trim())
  if (!match) return null
  const rgb = match[1]
  return {
    r: parseInt(rgb.slice(0, 2), 16),
    g: parseInt(rgb.slice(2, 4), 16),
    b: parseInt(rgb.slice(4, 6), 16),
    a: match[2] ? parseInt(match[2], 16) / 255 : 1,
  }
}

function numberToken(facts: FormulaFacts, start: number, end: number): number | null {
  const tokens = facts.tokens.slice(start, end)
  if (tokens.length !== 1 || tokens[0].kind !== 'num') return null
  const value = Number(tokens[0].text)
  return Number.isFinite(value) ? value : null
}

export type ColorParse =
  | { kind: 'literal'; color: Rgba }
  | { kind: 'unknown-name' }
  | { kind: 'not-literal' }

/** Classifies a color property formula. */
export function parseColorFormula(raw: string): ColorParse {
  const facts = scanFormula(raw)
  const tokens = facts.tokens
  if (tokens.length === 0) return { kind: 'not-literal' }

  if (tokens.length === 3 && tokens[0].text === 'Color' && tokens[1].text === '.' && tokens[2].kind === 'id') {
    const hex = NAMED_COLORS[tokens[2].text.toLowerCase()]
    if (!hex) return { kind: 'unknown-name' }
    const parsed = parseHex(hex)
    return parsed ? { kind: 'literal', color: parsed } : { kind: 'not-literal' }
  }

  const call = facts.calls[0]
  if (!call || call.nameIndex !== 0 || call.close !== tokens.length - 1) return { kind: 'not-literal' }

  if (call.name === 'ColorValue') {
    const inner = tokens.slice(call.open + 1, call.close)
    if (inner.length !== 1 || inner[0].kind !== 'str') return { kind: 'not-literal' }
    const parsed = parseHex(inner[0].text)
    if (parsed) return { kind: 'literal', color: parsed }
    const named = NAMED_COLORS[inner[0].text.trim().toLowerCase()]
    if (named) {
      const fromName = parseHex(named)
      if (fromName) return { kind: 'literal', color: fromName }
    }
    return { kind: 'unknown-name' }
  }

  if (call.name === 'RGBA') {
    // Four comma-separated numeric literals.
    const parts: number[] = []
    let start = call.open + 1
    for (let index = call.open + 1; index <= call.close; index += 1) {
      const atEnd = index === call.close
      if (atEnd || (tokens[index].kind === 'punct' && tokens[index].text === ',')) {
        const value = numberToken(facts, start, index)
        if (value === null) return { kind: 'not-literal' }
        parts.push(value)
        start = index + 1
      }
    }
    if (parts.length !== 4) return { kind: 'not-literal' }
    const [r, g, b, a] = parts
    if ([r, g, b].some((channel) => channel < 0 || channel > 255) || a < 0 || a > 1) return { kind: 'not-literal' }
    return { kind: 'literal', color: { r, g, b, a } }
  }

  return { kind: 'not-literal' }
}

function channel(value: number): number {
  const scaled = value / 255
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.x relative luminance. */
export function luminance(color: Rgba): number {
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

/** WCAG 2.x contrast ratio between two opaque colors, rounded to two decimals. */
export function contrastRatio(foreground: Rgba, background: Rgba): number {
  const a = luminance(foreground)
  const b = luminance(background)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100
}

export function toHex(color: Rgba): string {
  const part = (value: number) => Math.round(value).toString(16).padStart(2, '0').toUpperCase()
  const base = `#${part(color.r)}${part(color.g)}${part(color.b)}`
  return color.a >= 1 ? base : `${base}${part(color.a * 255)}`
}

/** WCAG large text: at least 18 point, or 14 point and bold. */
export function minimumContrast(size: number | null, bold: boolean): number {
  if (size !== null && (size >= 18 || (size >= 14 && bold))) return 3
  return 4.5
}
