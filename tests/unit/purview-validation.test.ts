import { describe, expect, it } from 'vitest'

import {
  cleanText,
  isAllowedPurviewHost,
  isFilterValue,
  isPowerPlatformRelatedType,
  parseAccountInput,
  parseAccountKey,
  safeErrorCode,
  skipTokenFromLink,
} from '@/lib/power-platform/purview/validation'

describe('Purview account allowlist', () => {
  it('accepts only the tenant endpoint and *.purview.azure.com account hosts', () => {
    expect(isAllowedPurviewHost('api.purview-service.microsoft.com')).toBe(true)
    expect(isAllowedPurviewHost('demo-account.purview.azure.com')).toBe(true)
    for (const host of [
      'purview.azure.com', 'a.purview.azure.com', '-bad.purview.azure.com', 'bad-.purview.azure.com',
      'demo.purview.azure.com.evil.test', 'demo.purview.azure.com:8443', 'evil.test', 'localhost',
      'management.azure.com', 'two.labels.purview.azure.com', 'DEMO_ACCOUNT.purview.azure.com', '',
    ]) expect(isAllowedPurviewHost(host), host).toBe(false)
    expect(isAllowedPurviewHost(undefined)).toBe(false)
  })

  it('resolves the account key the browser sends back, and rejects anything else', () => {
    expect(parseAccountKey('tenant')).toMatchObject({ kind: 'tenant', host: 'api.purview-service.microsoft.com' })
    expect(parseAccountKey(' Demo-Account.PURVIEW.azure.com ')).toMatchObject({ kind: 'account', name: 'demo-account', host: 'demo-account.purview.azure.com' })
    for (const key of ['demo-account', 'https://demo-account.purview.azure.com', 'evil.test', '169.254.169.254', '', 42, null]) {
      expect(parseAccountKey(key), String(key)).toBeNull()
    }
  })

  it('turns typed input into a host it builds itself and refuses URLs that could redirect a request', () => {
    expect(parseAccountInput('demo-account')?.host).toBe('demo-account.purview.azure.com')
    expect(parseAccountInput('demo-account.purview.azure.com')?.host).toBe('demo-account.purview.azure.com')
    expect(parseAccountInput('https://demo-account.purview.azure.com/catalog')?.host).toBe('demo-account.purview.azure.com')
    expect(parseAccountInput('https://api.purview-service.microsoft.com')?.kind).toBe('tenant')

    for (const input of [
      'http://demo-account.purview.azure.com',
      'https://user:pass@demo-account.purview.azure.com',
      'https://demo-account.purview.azure.com:8443',
      'https://demo-account.purview.azure.com/?next=https://evil.test',
      'https://demo-account.purview.azure.com/#frag',
      'https://evil.test/demo-account.purview.azure.com',
      'https://demo-account.purview.azure.com.evil.test',
      'https://169.254.169.254',
      'ab', 'x'.repeat(301), '', '   ',
    ]) expect(parseAccountInput(input), input).toBeNull()
  })
})

describe('Purview text and input hygiene', () => {
  it('reduces upstream text to one short printable line', () => {
    expect(cleanText('  <b>Revenue</b>\n\tper\u0000customer  ')).toBe('Revenue per customer')
    expect(cleanText('x'.repeat(50), 10)).toBe('xxxxxxxxx…')
    expect(cleanText('<script></script>')).toBeNull()
    expect(cleanText(42)).toBeNull()
  })

  it('keeps only short, safe error codes', () => {
    expect(safeErrorCode('Unauthorized')).toBe('Unauthorized')
    expect(safeErrorCode('AuthorizationFailed.Detail-1')).toBe('AuthorizationFailed.Detail-1')
    expect(safeErrorCode('Bearer eyJhbGciOi secret')).toBeNull()
    expect(safeErrorCode('x'.repeat(81))).toBeNull()
  })

  it('validates search filter values', () => {
    expect(isFilterValue('MICROSOFT.PERSONAL.EMAIL')).toBe(true)
    expect(isFilterValue('Power BI')).toBe(true)
    for (const value of ['', 'a"b', '{"or":[]}', 'x'.repeat(161), 'line\nbreak']) expect(isFilterValue(value), value).toBe(false)
  })

  it('reads a continuation token from nextLink without following the link', () => {
    expect(skipTokenFromLink('https://api.purview-service.microsoft.com/x?api-version=1&$skipToken=abc123')).toBe('abc123')
    expect(skipTokenFromLink('/account/collections?$skipToken=a%2Fb')).toBe('a/b')
    expect(skipTokenFromLink('https://x.test/?$skipToken=<script>')).toBeNull()
    expect(skipTokenFromLink('https://x.test/?other=1')).toBeNull()
    expect(skipTokenFromLink(undefined)).toBeNull()
  })

  it('recognizes the Data Map type families for Dataverse, Power BI, and Fabric by name only', () => {
    for (const name of ['dataverse_table', 'powerbi_dataset', 'Power BI', 'fabric_lakehouse', 'Fabric', 'trident_item']) {
      expect(isPowerPlatformRelatedType(name), name).toBe(true)
    }
    for (const name of ['azure_sql_table', 'powerbirdf', 'mydataverse_table', '', undefined]) {
      expect(isPowerPlatformRelatedType(name), String(name)).toBe(false)
    }
  })
})
