import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SetupVerificationView } from '@/app/multi-tenant/admin/setup-verification/SetupVerificationClient'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { AREAS, MANUAL_STEPS, PROBES } from '@/lib/setupVerification/catalog'
import { describeRunFailure } from '@/lib/setupVerification/failure'
import { describeResult, resultTone, statusLabelFor } from '@/lib/setupVerification/presentation'
import { REASON_CAUSE, REASON_TEXT, OWN_GUIDANCE } from '@/lib/setupVerification/reasons'
import { runSetupVerification } from '@/lib/setupVerification/runner'
import { PROBE_REASONS, type ProbeResult, type SetupVerificationReport } from '@/lib/setupVerification/types'
import { backend, makeDeps, storageReport, tokenFor } from '../support/setupVerificationFixtures'

const render = (props: Partial<Parameters<typeof SetupVerificationView>[0]> = {}) =>
  renderToStaticMarkup(createElement(SetupVerificationView, { report: null, running: false, failure: null, onRun: () => undefined, ...props }))

/** A run with one of every outcome the page has to show. */
async function mixedReport(): Promise<SetupVerificationReport> {
  const { deps } = makeDeps({
    tokens: {
      flowService: new DelegatedAuthRequiredError('consent_required', 'AADSTS65001'),
      arm: new DelegatedAuthRequiredError('consent_required', 'AADSTS50076 S2S33107'),
      powerPlatformApi: tokenFor('powerPlatformApi', { scp: 'ResourceQuery.Resources.Read' }),
    },
    responses: { 'GET api.bap.microsoft.com': { status: 403 } },
    env: { AUTH_URL: 'https://portal.example.test' },
    storage: storageReport({ cosmos: backend('cosmos', 'unreachable', 'connect_failed') }),
  })
  return runSetupVerification(deps)
}

describe('Setup verification page before a run', () => {
  it('lists every area, every automated check and every manual step as not run', () => {
    const html = render()
    expect(html).toContain('Setup verification')
    expect(html).toMatch(/<button type="button"[^>]*>[\s\S]*Run verification/)
    for (const area of AREAS) expect(html, area.title).toContain(area.title.replace('&', '&amp;'))
    for (const probe of PROBES) expect(html, probe.id).toContain(`data-probe="${probe.id}" data-status="not_run"`)
    for (const step of MANUAL_STEPS) expect(html, step.id).toContain(`data-probe="${step.id}" data-status="not_run"`)
    expect(html).toContain('Not run yet. Choose Run verification.')
    expect(html).not.toContain('Copy summary')
  })

  it('says what it does and does not do, and links to the checklist', () => {
    const html = render()
    expect(html).toContain('grants no consent, changes no role, writes nothing and never submits a Copilot credit report')
    expect(html).toContain('Nothing here is a live-tenant result')
    expect(html).toContain('/docs/LIVE-ACCEPTANCE.md')
    expect(html).toContain('What a run cannot prove')
  })

  it('shows a busy state while a run is in progress', () => {
    const html = render({ running: true })
    expect(html).toContain('Running…')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('Running the checks. This can take up to 45 seconds.')
  })
})

describe('Setup verification page after a run', () => {
  it('shows every status with a text label, never color alone', async () => {
    const html = render({ report: await mixedReport() })
    for (const label of ['Passed', 'Passed, partial', 'Needs consent', 'Needs MFA', 'Needs role', 'Unavailable', 'Not configured', 'Not run']) {
      expect(html, label).toContain(`</svg>${label}</span>`)
    }
    const pills = html.match(/<span class="portal-standard-status[^"]*">.*?<\/span>/g) ?? []
    expect(pills.length).toBeGreaterThan(20)
    for (const pill of pills) {
      expect(pill).toContain('aria-hidden="true"')
      expect(pill.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim().length).toBeGreaterThan(2)
    }
  })

  it('explains each failure with the shared access state: cause, who can fix it, next action', async () => {
    const html = render({ report: await mixedReport() })
    expect(html).toContain('Admin consent is needed')
    expect(html).toContain('Microsoft Flow Service (Flows.Read.All)')
    expect(html).toContain('An extra sign-in step is needed')
    expect(html).toContain('Who can fix this')
    expect(html).toContain('Your Entra administrator')
    expect(html).toContain('Microsoft denied access')
    expect(html).toContain('Portal storage is unavailable')
    expect(html).toContain('This feature is not set up')
    expect(html).toContain('Copy a request for your admin')
    expect(html).toContain('Sign in again')
    expect(html).toContain('Open the permissions guide')
    expect(html).toContain('<summary')
    expect(html).toContain('What to do')
  })

  it('never reports a failed check as passed, and the result line reflects the worst core outcome', async () => {
    const report = await mixedReport()
    const html = render({ report })
    expect(report.summary.overall).toBe('blocked')
    expect(html).toContain('Core checks failed')
    expect(html).toContain('portal-standard-status-danger')
    expect(html).toContain('data-probe="power-apps-bap" data-status="needs_role"')
    expect(html).toContain('data-probe="dataverse" data-status="not_run"')
  })

  it('offers a copyable plain-text summary, and the manual steps stay not run', async () => {
    const html = render({ report: await mixedReport() })
    expect(html).toContain('Copy summary')
    expect(html).toContain('aria-label="Plain-text summary"')
    expect(html).toContain('Setup verification (read-only automated checks)')
    expect(html).toContain('Manual, not run by this page')
    expect(html).toContain('Manual steps not run by this page')
  })

  it('shows facts and storage notes in fixed wording', async () => {
    const html = render({ report: await mixedReport() })
    expect(html).toContain('ResourceQuery.Resources.Read: granted')
    expect(html).toContain('The connection was refused or could not be opened.')
  })
})

describe('Setup verification page markup', () => {
  it('is labelled regions with live status text and keyboard-operable controls', async () => {
    const html = render({ report: await mixedReport() })
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect((html.match(/<section aria-labelledby/g) ?? []).length).toBeGreaterThan(10)
    expect(html).toMatch(/<h1[^>]*>Setup verification<\/h1>/)
    expect(html).toContain('<details')
    expect(html).toContain('<summary')
    expect(html).not.toMatch(/tabindex="[1-9]/)
  })

  it('opens external links in a new tab safely and says so', () => {
    const html = render()
    for (const link of html.match(/<a [^>]*target="_blank"[^>]*>/g) ?? []) expect(link).toContain('rel="noopener noreferrer"')
    expect(html).toContain('(opens in a new tab)')
  })

  it('links to real headings in the checklist', async () => {
    const doc = readFileSync(path.join(import.meta.dirname, '..', '..', 'docs', 'LIVE-ACCEPTANCE.md'), 'utf8')
    const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
    const anchors = new Set([...doc.matchAll(/^#{1,6}\s+(.+?)\r?$/gm)].map(match => slug(match[1])))
    const hrefs = [...render({ report: await mixedReport() }).matchAll(/href="https:\/\/github\.com\/russrimm\/PowerPlatformPortal\/blob\/main\/docs\/LIVE-ACCEPTANCE\.md(?:#([\w-]+))?"/g)]
    expect(hrefs.length).toBeGreaterThan(AREAS.length)
    for (const [, anchor] of hrefs) if (anchor) expect(anchors.has(anchor), anchor).toBe(true)
  })

  it('lets long text wrap on narrow screens and uses theme tokens only', async () => {
    const html = render({ report: await mixedReport() })
    expect(html).toContain('break-words')
    expect(html).toContain('flex-col')
    expect(html).toContain('sm:flex-row')
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(html).not.toMatch(/style="/)
    expect(html).toContain('text-(--portal-standard-text)')
  })

  it('shows a failed request as an alert in fixed wording', () => {
    const failure = describeRunFailure(429, { code: 'too_soon' }, 9)
    const html = render({ failure })
    expect(html).toContain('role="alert"')
    expect(html).toContain('A verification was started a moment ago. Try again in 9 seconds.')
  })

  it('shows the shared sign-in state when the session ended', () => {
    const html = render({ failure: describeRunFailure(401, { error: 'Unauthorized' }, null) })
    expect(html).toContain('Your sign-in expired')
    expect(html).toContain('Sign in again')
  })
})

describe('describing a result', () => {
  const result = (overrides: Partial<ProbeResult>): ProbeResult => ({
    id: 'flow-service', area: 'a', label: 'x', requirement: 'feature', automated: true, status: 'needs_consent', reason: 'consent_required',
    coverage: 'partial', latencyMs: 1, facts: [], ...overrides,
  })

  it('has wording and a cause or guidance for every reason, so no failure is left unexplained', () => {
    for (const reason of PROBE_REASONS) {
      expect(REASON_TEXT[reason], reason).toBeTruthy()
      expect(Object.hasOwn(REASON_CAUSE, reason), reason).toBe(true)
    }
    const failing = PROBE_REASONS.filter(reason => !reason.startsWith('ok') && reason !== 'manual_only')
    for (const reason of failing) {
      expect(REASON_CAUSE[reason] !== null || OWN_GUIDANCE[reason] !== undefined, `${reason} is explained`).toBe(true)
    }
  })

  it('labels partial passes distinctly, with a warning tone', () => {
    expect(statusLabelFor(result({ status: 'passed', reason: 'ok', coverage: 'complete' }))).toBe('Passed')
    expect(statusLabelFor(result({ status: 'passed', reason: 'ok_sampled', coverage: 'partial' }))).toBe('Passed, partial')
    expect(resultTone(result({ status: 'passed', coverage: 'complete' }))).toBe('success')
    expect(resultTone(result({ status: 'passed', coverage: 'partial' }))).toBe('warning')
    expect(resultTone(result({ status: 'unavailable', reason: 'timeout' }))).toBe('danger')
  })

  it('names the audience and the missing scope when consent is the cause', () => {
    const view = describeResult(result({
      id: 'power-platform-api', facts: [{ label: 'ResourceQuery.Resources.Read', value: 'not granted' }],
    }))
    expect(view.access?.cause).toBe('consent_required')
    expect(view.access?.fixer).toBe('entra_admin')
    expect(view.access?.requirement).toContain('Power Platform API')
    expect(view.access?.requirement).toContain('ResourceQuery.Resources.Read')
    expect(view.access?.action.text).not.toMatch(/https?:\/\/(?!github\.com\/russrimm\/PowerPlatformPortal\/blob\/main\/docs\/)/)
  })

  it('points a storage role gap at the portal operator, with the closed storage reason', () => {
    const view = describeResult(result({ id: 'storage-cosmos', status: 'needs_role', reason: 'storage_backend', storageReason: 'forbidden' }))
    expect(view.access?.cause).toBe('storage_unavailable')
    expect(view.access?.fixer).toBe('operator')
    expect(view.storageNote).toContain('data-plane role')
  })

  it('treats an unconfigured storage backend as a setup gap, not an outage', () => {
    const view = describeResult(result({ id: 'storage-redis', status: 'not_configured', reason: 'storage_backend', storageReason: 'not_configured' }))
    expect(view.access?.cause).toBe('not_configured')
  })

  it('gives its own guidance where the shared states do not apply', () => {
    const view = describeResult(result({ status: 'unavailable', reason: 'tenant_unsupported' }))
    expect(view.access).toBeNull()
    expect(view.own?.fixerLabel).toBe('You')
    expect(view.own?.nextStep).toContain('Switch the tenant selector')
  })

  it('adds nothing to a pass or a manual step', () => {
    expect(describeResult(result({ status: 'passed', reason: 'ok' })).access).toBeNull()
    expect(describeResult(result({ status: 'not_run', reason: 'manual_only', automated: false })).own).toBeNull()
  })
})

describe('describing a failed request', () => {
  it('maps the server\'s own codes, never its text', () => {
    expect(describeRunFailure(403, { code: 'portal_permission_required', requiredPermission: 'rbac.manage' }, null).access?.cause).toBe('portal_permission')
    expect(describeRunFailure(403, { code: 'tenant_not_authorized' }, null).message).toContain('not registered')
    expect(describeRunFailure(403, { reason: 'origin-mismatch' }, null).message).toContain('AUTH_URL')
    expect(describeRunFailure(429, { code: 'run_in_progress' }, 30).message).toBe('A verification run is already in progress. Try again in 30 seconds.')
    expect(describeRunFailure(429, { code: 'too_soon' }, null).message).toContain('Try again shortly.')
    expect(describeRunFailure(500, { error: 'boom' }, null).message).toContain('HTTP 500')
  })
})
