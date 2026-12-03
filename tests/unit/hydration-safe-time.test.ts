import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EnvironmentsClientProps } from '@/app/power-platform/environments/EnvironmentsClient'

vi.mock('next-auth/react', () => ({ useSession: () => ({ data: null, status: 'unauthenticated' }) }))

// The server HTML and the browser's first render must match. These tests render the same props in two
// different "machines" (clock, time zone, default locale) and require identical markup, which is what
// React compares during hydration.
interface Machine {
  now: string
  timeZone: string
  locale: string
}

const SERVER: Machine = { now: '2026-12-03T00:05:00.000Z', timeZone: 'UTC', locale: 'en-US' }
const BROWSER: Machine = { now: '2026-12-03T00:09:30.000Z', timeZone: 'Asia/Tokyo', locale: 'de-DE' }

const NativeDateTimeFormat = Intl.DateTimeFormat
const nativeLocaleMethods = {
  toLocaleString: Date.prototype.toLocaleString,
  toLocaleDateString: Date.prototype.toLocaleDateString,
  toLocaleTimeString: Date.prototype.toLocaleTimeString,
}

// Switches the clock, the time zone, and the default locale that `Intl` and `toLocale*String` fall back to.
function applyMachine(machine: Machine) {
  vi.stubEnv('TZ', machine.timeZone)
  vi.setSystemTime(new Date(machine.now))
  class LocaleDateTimeFormat extends NativeDateTimeFormat {
    constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      super(locales ?? machine.locale, options)
    }
  }
  vi.stubGlobal('Intl', Object.create(Intl, { DateTimeFormat: { value: LocaleDateTimeFormat } }))
  for (const [method, native] of Object.entries(nativeLocaleMethods)) {
    vi.spyOn(Date.prototype, method as keyof typeof nativeLocaleMethods).mockImplementation(function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return native.call(this, locales ?? machine.locale, options)
    })
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('DataFreshness hydration', () => {
  const updatedAt = '2026-12-03T00:00:00.000Z'

  async function renderOn(machine: Machine) {
    vi.resetModules()
    applyMachine(machine)
    const { default: DataFreshness } = await import('@/app/components/DataFreshness')
    return renderToString(createElement(DataFreshness, { updatedAt, scope: 'Contoso' }))
  }

  it('renders the same markup on the server and in the browser regardless of clock, time zone, or locale', async () => {
    const server = await renderOn(SERVER)
    const browser = await renderOn(BROWSER)
    expect(browser).toBe(server)
    expect(server).toContain(`dateTime="${updatedAt}"`)
    expect(server).not.toMatch(/\d+[mhd] ago|just now/i)
  })
})

describe('Environments page hydration', () => {
  const updatedAt = '2026-12-03T00:00:00.000Z'
  const environments: NonNullable<EnvironmentsClientProps['initialEnvironments']> = [{
    id: '/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/00000000-0000-0000-0000-000000000001',
    name: '00000000-0000-0000-0000-000000000001',
    properties: { displayName: 'Contoso Dev', environmentSku: 'Sandbox', states: { management: { id: 'Ready' } } },
  }]

  async function renderOn(machine: Machine) {
    vi.resetModules()
    applyMachine(machine)
    const { default: EnvironmentsClient } = await import('@/app/power-platform/environments/EnvironmentsClient')
    const props: EnvironmentsClientProps = { initialEnvironments: environments, initialUpdatedAt: updatedAt }
    return renderToString(createElement<EnvironmentsClientProps>(EnvironmentsClient, props))
  }

  it('shows the server-captured retrieval time and renders identically when the browser clock and zone differ', async () => {
    const server = await renderOn(SERVER)
    const browser = await renderOn(BROWSER)
    expect(server).toContain(`dateTime="${updatedAt}"`)
    expect(browser).toBe(server)
  }, 60_000)
})
