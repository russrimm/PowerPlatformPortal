import { beforeEach, describe, expect, it, vi } from 'vitest'

const pages = vi.hoisted(() => ({ items: [] as unknown[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphClient', () => ({
  getBapTokenForUser: vi.fn(), getDataverseTokenForUser: vi.fn(), getPowerAppsTokenForUser: vi.fn(),
}))
vi.mock('@/lib/dataversePagination', () => ({
  fetchODataJson: vi.fn(),
  walkODataPages: vi.fn(async () => ({ items: pages.items, stopReason: 'complete' })),
}))

import { fetchCanvasApps } from '@/lib/power-platform/dlp-impact-sources'

const environment = { id: 'env-1', displayName: 'Fixture environment', hasDataverse: false } as unknown as Parameters<typeof fetchCanvasApps>[0]

beforeEach(() => {
  pages.items = []
})

describe('DLP impact app listing', () => {
  it('lists code apps as their own type instead of calling them canvas apps', async () => {
    pages.items = [
      { name: 'canvas-1', appType: 'CanvasApp', properties: { displayName: 'Canvas', connectionReferences: {} } },
      { name: 'canvas-2', properties: { displayName: 'Untagged canvas' } },
      { name: 'code-1', appType: 'CodeApp', properties: { displayName: 'Code', owner: { email: 'owner@example.test' } } },
      { name: '', properties: { displayName: 'No identity' } },
    ]

    const apps = await fetchCanvasApps(environment, 'token')

    expect(apps.map(app => [app.id, app.type])).toEqual([
      ['canvas-1', 'CanvasApp'], ['canvas-2', 'CanvasApp'], ['code-1', 'CodeApp'],
    ])
    expect(apps[2]).toMatchObject({ name: 'Code', owner: 'owner@example.test', environmentId: 'env-1' })
  })
})
