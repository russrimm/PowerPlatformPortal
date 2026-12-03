import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string) => { throw new Error(`NEXT_REDIRECT ${to}`) }),
}))
vi.mock('next/navigation', () => ({ redirect: navigation.redirect }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: {} }, status: 'authenticated' }) }))

import AREAS from '@/app/graph-explorer/nav-areas'
import PowerPlatformPage from '@/app/power-platform/page'
import { fetchPostureSignal, loadPostureSignals } from '@/app/power-platform/postureClient'
import { HomeSkeleton } from '@/components/home/HomeSkeleton'
import { MoreResources } from '@/components/home/BrowseByArea'
import { JobCards } from '@/components/home/HomeJobs'
import { collectNavSearchResults, mapAreasToNavGroups } from '@/components/nav/navModel'
import { HOME_JOBS, HOME_RESOURCES } from '@/lib/home-jobs'
import type { PostureFetchResult, PostureSignal } from '@/lib/power-platform/posture'
import {
  POSTURE_SIGNALS, applyPostureResult, checkProblems, initialPostureEntries, retryableSignals, startPostureRefresh,
} from '@/lib/power-platform/posture'
import { ROUTES, buildBreadcrumbTrail } from '@/lib/route-registry'

const root = path.resolve(import.meta.dirname, '..', '..')
const groups = mapAreasToNavGroups(AREAS)
const search = collectNavSearchResults(groups)

describe('home job cards', () => {
  const destinations = HOME_JOBS.flatMap(job => [job.href, ...job.links.map(link => link.href)])

  it('has eight verb-first jobs, each with a one-line description and a small set of shortcuts', () => {
    expect(HOME_JOBS).toHaveLength(8)
    expect(new Set(HOME_JOBS.map(job => job.id)).size).toBe(8)
    for (const job of HOME_JOBS) {
      expect(job.title, job.id).toMatch(/^(Find|Troubleshoot|See|Review|Check|Approve) /)
      expect(job.description, job.id).toMatch(/^[^\n]+\.$/)
      expect(job.links.length, job.id).toBeLessThanOrEqual(3)
      for (const link of job.links) expect(link.label.trim(), job.id).not.toBe('')
    }
  })

  it('sends every card and shortcut to a registered page that menu search can find', () => {
    for (const href of destinations) {
      expect(ROUTES[href], href).toMatchObject({ navigable: true })
      expect(search.some(result => result.href === href), `${href} is searchable`).toBe(true)
    }
    expect(new Set(HOME_JOBS.map(job => job.href)).size).toBe(HOME_JOBS.length)
  })

  it('renders each title as a link with its description and shortcuts visible as text', () => {
    const markup = renderToStaticMarkup(createElement(JobCards, { pendingReviews: null }))
    expect(markup).toContain('What do you want to do?')
    for (const job of HOME_JOBS) {
      expect(markup, job.id).toContain(`href="${job.href}"`)
      expect(markup, job.id).toContain(job.title)
      expect(markup, job.id).toContain(job.description.replace(/'/g, '&#x27;'))
      for (const link of job.links) expect(markup, `${job.id} ${link.href}`).toContain(`href="${link.href}"`)
    }
    expect(markup).not.toMatch(/<a [^>]*title=/)
  })

  it('shows the pending count on the approval card only once the review check has answered', () => {
    const render = (pendingReviews: number | null) => renderToStaticMarkup(createElement(JobCards, { pendingReviews }))
    expect(render(3)).toContain('3 pending')
    expect(render(1200)).toContain('1,200 pending')
    expect(render(0)).toContain('None waiting')
    const unknown = render(null)
    expect(unknown).not.toMatch(/pending<|None waiting/)
  })
})

describe('outside resources', () => {
  it('links the Copilot and Agentic Platform chart on its published address, in a new tab, safely', () => {
    const markup = renderToStaticMarkup(createElement(MoreResources))
    expect(markup).toContain('Microsoft Copilot and Agentic Platform chart')
    expect(markup).toContain('href="https://www.russrimmerman.com/copilot-agentic-platform/"')
    expect(markup).toContain('target="_blank"')
    expect(markup).toContain('rel="noopener noreferrer"')
    expect(markup).toContain('(opens in a new tab)')
  })

  it('lists only absolute https addresses, because they are not pages in this portal', () => {
    for (const resource of HOME_RESOURCES) {
      expect(new URL(resource.href).protocol, resource.id).toBe('https:')
      expect(ROUTES[resource.href], resource.id).toBeUndefined()
    }
  })
})

describe('one home', () => {
  afterEach(() => navigation.redirect.mockClear())

  it('sends /power-platform to the home page at /', () => {
    expect(() => PowerPlatformPage()).toThrow('NEXT_REDIRECT /')
    expect(navigation.redirect).toHaveBeenCalledWith('/')
    expect(ROUTES['/power-platform']).toMatchObject({ redirectTo: '/', navigable: false })
  })

  it('points the breadcrumb home links at / and drops the old Power Platform crumb', () => {
    const source = readFileSync(path.join(root, 'src', 'app', 'components', 'Breadcrumb.tsx'), 'utf8')
    expect(source).not.toContain('href="/power-platform"')
    expect(source.match(/href="\/"/g)).toHaveLength(2)
    expect(buildBreadcrumbTrail('/power-platform/dlp-impact').map(crumb => crumb.path)).not.toContain('/power-platform')
  })
})

describe('loading placeholder', () => {
  it('has the footprint of the loaded home page: one block per job, per figure, and per area', () => {
    const markup = renderToStaticMarkup(createElement(HomeSkeleton))
    expect(markup).toContain('aria-hidden="true"')
    expect(markup.match(/min-h-28/g)).toHaveLength(HOME_JOBS.length)
    expect(markup.match(/min-h-16/g)).toHaveLength(POSTURE_SIGNALS.length)
    expect(markup.match(/border-t pt-5/g)).toHaveLength(groups.length)
    expect(markup).not.toMatch(/<a |<button/)
  })
})

describe('loading each check on its own', () => {
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const okBody = (signal: PostureSignal) => ({ signal, generatedAt: '2026-11-22T12:00:00.000Z', tile: { status: 'ok', pending: 1 } })

  afterEach(() => vi.unstubAllGlobals())

  it('shows each check the moment it answers, without waiting for the slowest', async () => {
    let releaseEnvironments: (response: Response) => void = () => undefined
    const requested: string[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      requested.push(url)
      const signal = url.split('/').at(-1) as PostureSignal
      return signal === 'environments'
        ? new Promise<Response>(resolve => { releaseEnvironments = resolve })
        : Promise.resolve(jsonResponse(okBody(signal)))
    }))

    const arrived: PostureSignal[] = []
    const done = loadPostureSignals({ signal: new AbortController().signal, onResult: signal => arrived.push(signal) })
    await vi.waitFor(() => expect(arrived).toHaveLength(4))

    // Every check was asked for at once, and the slow one is still outstanding.
    expect(requested.sort()).toEqual(POSTURE_SIGNALS.map(signal => `/api/power-platform/posture/${signal}`).sort())
    expect(arrived).not.toContain('environments')

    releaseEnvironments(jsonResponse(okBody('environments')))
    await done
    expect(arrived).toHaveLength(5)
    expect(arrived.at(-1)).toBe('environments')
  })

  it('says why each request failed: the server\'s own access signals, a portal error, or a dropped connection', async () => {
    const results: Record<string, PostureFetchResult | null> = {}
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const signal = url.split('/').at(-1)
      if (signal === 'environments') return jsonResponse({ error: 'Unauthorized' }, 401)
      if (signal === 'capacity') return jsonResponse({ code: 'portal_permission_required', requiredPermission: 'portal.read' }, 403)
      if (signal === 'drift') return jsonResponse({ error: 'upstream exploded at https://contoso.example/secret' }, 500)
      if (signal === 'review') throw new TypeError('network down')
      return jsonResponse({ unexpected: true })
    }))
    for (const signal of POSTURE_SIGNALS) results[signal] = await fetchPostureSignal(signal, new AbortController().signal)

    expect(results.environments).toMatchObject({ ok: false, failure: { kind: 'access', access: { cause: 'session_expired' } } })
    expect(results.capacity).toMatchObject({ ok: false, failure: { kind: 'access', access: { cause: 'portal_permission' } } })
    // A bare 500 and a 200 that is not a tile are the portal's fault, a dropped connection is the network's, and none claims an access cause.
    expect(results.drift).toEqual({ ok: false, failure: { kind: 'portal' } })
    expect(results.review).toEqual({ ok: false, failure: { kind: 'network' } })
    expect(results.activity).toEqual({ ok: false, failure: { kind: 'portal' } })
    expect(JSON.stringify(results)).not.toMatch(/contoso|secret/)
  })

  it('reads an unreadable 200 body as a portal fault and a 5xx page that is not JSON as a portal error', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (
      url.endsWith('/drift')
        ? new Response('<html>Bad gateway</html>', { status: 502 })
        : new Response('not json', { status: 200 })
    )))
    expect(await fetchPostureSignal('drift', new AbortController().signal)).toEqual({ ok: false, failure: { kind: 'portal' } })
    expect(await fetchPostureSignal('review', new AbortController().signal)).toEqual({ ok: false, failure: { kind: 'portal' } })
  })

  it('asks again for only the checks that failed and leaves the figures that loaded alone', async () => {
    const requested: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      requested.push(url.split('/').at(-1) as string)
      return jsonResponse(okBody(url.split('/').at(-1) as PostureSignal))
    }))

    // Environments and drift failed (portal error, dropped connection); capacity needs consent; review and activity ran.
    const tile = { status: 'ok' as const, pending: 7 }
    let entries = initialPostureEntries()
    entries = applyPostureResult(entries, 'environments', { ok: false, failure: { kind: 'portal' } })
    entries = applyPostureResult(entries, 'drift', { ok: false, failure: { kind: 'network' } })
    entries = applyPostureResult(entries, 'capacity', {
      ok: true, generatedAt: 'then', tile: { status: 'unauthorized', cause: 'consent_required' } as never,
    })
    entries = applyPostureResult(entries, 'review', { ok: true, generatedAt: 'then', tile: tile as never })
    entries = applyPostureResult(entries, 'activity', { ok: true, generatedAt: 'then', tile: tile as never })

    const targets = retryableSignals(entries)
    expect(targets).toEqual(['environments', 'drift'])
    entries = startPostureRefresh(entries, targets)
    await loadPostureSignals({
      signal: new AbortController().signal,
      signals: targets,
      onResult: (signal, result) => { entries = applyPostureResult(entries, signal, result) },
    })

    expect(requested.sort()).toEqual(['drift', 'environments'])
    expect(entries.environments).toMatchObject({ loading: false, failed: false, failure: null, tile: { status: 'ok' } })
    expect(entries.drift).toMatchObject({ loading: false, failed: false, failure: null, tile: { status: 'ok' } })
    expect(entries.review.tile).toBe(tile)
    expect(entries.activity.generatedAt).toBe('then')
    expect(checkProblems(entries).map(problem => problem.signal)).toEqual(['capacity'])
  })

  it('ignores answers that arrive after the page asked to stop', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      controller.abort()
      return jsonResponse(okBody(url.split('/').at(-1) as PostureSignal))
    }))
    const onResult = vi.fn()
    await loadPostureSignals({ signal: controller.signal, onResult })
    expect(onResult).not.toHaveBeenCalled()
  })
})
