import { describe, expect, it } from 'vitest'

import {
  DATAVERSE_API_PATH_PREFIX,
  resolveDataverseNextLink,
  resolveSameOriginNextLink,
} from '@/lib/continuationLink'

const ORG = 'https://contoso.crm.dynamics.com'
const API = `${ORG}/api/data/v9.2`

describe('resolveDataverseNextLink', () => {
  it('returns a same-origin link under /api/data/ unchanged', () => {
    const link = `${API}/accounts?$skiptoken=%3Ccookie%2F%3E`
    expect(resolveDataverseNextLink(ORG, link)).toBe(link)
  })

  it('resolves a root-relative link against the environment origin', () => {
    expect(resolveDataverseNextLink(`${ORG}/`, '/api/data/v9.2/accounts?x=1')).toBe(`${API}/accounts?x=1`)
  })

  it('pins a link to one collection when exactPath is given, ignoring path case', () => {
    expect(resolveDataverseNextLink(ORG, `${API}/entitydefinitions?x=1`, { exactPath: '/api/data/v9.2/EntityDefinitions' })).not.toBeNull()
    expect(resolveDataverseNextLink(ORG, `${API}/systemusers`, { exactPath: '/api/data/v9.2/EntityDefinitions' })).toBeNull()
    expect(resolveDataverseNextLink(ORG, `${API}/EntityDefinitions/extra`, { exactPath: '/api/data/v9.2/EntityDefinitions' })).toBeNull()
  })

  it.each([
    ['another host', 'https://evil.example.test/api/data/v9.2/accounts'],
    ['a look-alike suffix', 'https://contoso.crm.dynamics.com.evil.example.test/api/data/v9.2/accounts'],
    ['a look-alike prefix that starts with the org URL', 'https://contoso.crm.dynamics.com@evil.example.test/api/data/v9.2/accounts'],
    ['userinfo on the real host', 'https://user:secret@contoso.crm.dynamics.com/api/data/v9.2/accounts'],
    ['a username only', 'https://user@contoso.crm.dynamics.com/api/data/v9.2/accounts'],
    ['a different port', 'https://contoso.crm.dynamics.com:8443/api/data/v9.2/accounts'],
    ['plain http', 'http://contoso.crm.dynamics.com/api/data/v9.2/accounts'],
    ['a protocol-relative link', '//evil.example.test/api/data/v9.2/accounts'],
    ['a backslash host trick', 'https://evil.example.test\\@contoso.crm.dynamics.com/api/data/v9.2/accounts'],
    ['a path outside /api/data/', `${ORG}/api/other/accounts`],
    ['the org root', `${ORG}/`],
    ['a dot-segment escape', `${API}/../../XRMServices/2011/Organization.svc`],
    ['an encoded dot-segment escape', `${API}/%2e%2e/%2e%2e/XRMServices`],
    ['an encoded slash', `${API}/accounts%2Fsystemusers`],
    ['an encoded backslash', `${API}/accounts%5Csystemusers`],
    ['a fragment', `${API}/accounts#frag`],
    ['a javascript scheme', 'javascript:alert(1)'],
    ['a data scheme', 'data:text/plain,x'],
    ['an empty string', ''],
    ['a non-string', 42],
    ['null', null],
    ['an oversized link', `${API}/accounts?x=${'a'.repeat(9000)}`],
  ])('rejects %s', (_label, link) => {
    expect(resolveDataverseNextLink(ORG, link)).toBeNull()
  })

  it('rejects when the environment URL itself is unusable', () => {
    expect(resolveDataverseNextLink('not a url', `${API}/accounts`)).toBeNull()
  })

  it('exposes the path prefix it enforces', () => {
    expect(DATAVERSE_API_PATH_PREFIX).toBe('/api/data/')
  })
})

describe('resolveSameOriginNextLink', () => {
  it('enforces an optional path prefix and exact path independently of Dataverse', () => {
    const scope = { allowedOrigin: 'https://api.bap.microsoft.com' }
    expect(resolveSameOriginNextLink('https://api.bap.microsoft.com/x?y=1', 'https://api.bap.microsoft.com/x', scope)).toBe(
      'https://api.bap.microsoft.com/x?y=1',
    )
    expect(resolveSameOriginNextLink('https://api.bap.microsoft.com.evil.example.test/x', 'https://api.bap.microsoft.com/x', scope)).toBeNull()
    expect(resolveSameOriginNextLink('https://api.bap.microsoft.com/other', 'https://api.bap.microsoft.com/x', { ...scope, exactPath: '/x' })).toBeNull()
  })
})
