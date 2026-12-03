import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Radix renders dialog content through a portal that does not exist during server rendering.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? createElement('div', null, children) : null),
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))

import ConversationModal from '@/app/power-platform/environments/components/ConversationModal'
import { fetchConversationTranscripts } from '@/app/power-platform/environments/services/dataFetchers'

type Props = Parameters<typeof ConversationModal>[0]
const render = (props: Partial<Props>) => renderToStaticMarkup(createElement(ConversationModal, {
  isOpen: true,
  onClose: () => undefined,
  conversations: [],
  userDisplayNames: {},
  fetchUserDisplayName: async () => undefined,
  ...props,
}))

// The body the conversationtranscripts route sends when Dataverse answers 403 (0x80040220).
const FORBIDDEN_BODY = {
  error:
    'You do not have permission to read conversation transcripts in this environment. ' +
    'It needs the Bot Transcript Viewer security role. Ask an environment administrator to assign it to you.',
  code: 'dataverse_role_required',
  requiredRole: 'Bot Transcript Viewer',
  permissionError: true,
}

function respondWith(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })))
}

async function loadFailure(status: number, body: unknown) {
  respondWith(status, body)
  const states: Array<Record<string, unknown>> = []
  await fetchConversationTranscripts('https://contoso-1.crm.dynamics.com', (next: unknown) => {
    if (typeof next === 'object' && next !== null) states.push(next as Record<string, unknown>)
  })
  return states.at(-1) as Pick<Props, 'error' | 'failure'> & { loading: boolean }
}

describe('Environments conversation transcripts modal', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the missing Bot Transcript Viewer role and who to ask when Dataverse refuses the read', async () => {
    const state = await loadFailure(403, FORBIDDEN_BODY)
    expect(state.loading).toBe(false)
    expect(state.error).toBe(FORBIDDEN_BODY.error)

    const html = render({ error: state.error, failure: state.failure, onRetry: () => undefined })

    expect(html).toContain('data-access-cause="dataverse_role"')
    expect(html).toContain('A Dataverse security role is needed')
    expect(html).toContain('Bot Transcript Viewer security role in this environment')
    expect(html).toContain('An administrator of this environment')
    expect(html).toContain('Copy a request for your admin')
    expect(html).not.toContain('Request failed')
    // A refusal is not "no transcripts", and there is nothing to search while it stands.
    expect(html).not.toContain('No transcripts available')
    expect(html).not.toContain('Search conversation transcripts')
    expect(html).toContain('Could not be loaded')
    expect(html).not.toMatch(/0 transcripts/)
  })

  it('offers a retry for a Dataverse outage and says it is not a permission problem', async () => {
    const state = await loadFailure(502, {
      error: 'Dataverse returned an error or did not respond, so conversation transcripts could not be read. Try again in a few minutes.',
      code: 'dataverse_unavailable',
    })

    const html = render({ error: state.error, failure: state.failure, onRetry: () => undefined })

    expect(html).toContain('data-access-cause="service_unavailable"')
    expect(html).toContain('Try again')
    expect(html).toContain('not a permission problem')
    expect(html).not.toContain('No transcripts available')
  })

  it('keeps consent distinct: an administrator grants it, and signing in again is not offered as the fix', async () => {
    const state = await loadFailure(401, {
      error: 'reauth_required', reason: 'consent_required', consentRequired: true,
      details: 'An administrator must grant this portal the delegated Dataverse permission.',
    })

    const html = render({ error: state.error, failure: state.failure, onRetry: () => undefined })

    expect(html).toContain('data-access-cause="consent_required"')
    expect(html).toContain('Your Entra administrator')
    expect(html).not.toContain('reauth_required')
  })

  it('shows the plain message with a retry for a failure that names no cause, never a machine code', async () => {
    const state = await loadFailure(500, { error: 'internal_error' })

    const html = render({ error: state.error, failure: state.failure, onRetry: () => undefined })

    expect(html).toContain('Transcripts could not be loaded')
    expect(html).toContain('Something went wrong with conversation transcripts. Try again.')
    expect(html).toContain('Try again')
    expect(html).not.toContain('internal_error')
    expect(html).not.toContain('data-access-cause')
  })

  it('tells loading, empty and failed apart', () => {
    expect(render({ isLoading: true })).toContain('Loading transcripts…')
    expect(render({ isLoading: true, error: 'x' })).not.toContain('could not be loaded')

    const empty = render({})
    expect(empty).toContain('No transcripts available')
    expect(empty).toContain('0 transcripts')
    expect(empty).not.toContain('role="alert"')
  })
})
