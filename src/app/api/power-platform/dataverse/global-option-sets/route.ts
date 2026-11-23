// Global Option Sets (GlobalOptionSetDefinitions) endpoint
// GET /api/power-platform/dataverse/global-option-sets?instanceUrl=...
// Returns all global choice sets (option sets) defined in the Dataverse environment,
// including their options/values with labels and colors.
// Requires System Administrator or System Customizer security role on the application user.

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { NextRequest } from 'next/server'
import { createScopedMemoryCache, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientErrorResponse } from '@/lib/api-errors'

// 5-minute in-memory cache per instance URL
const CACHE_TTL_MS = 5 * 60 * 1000
const cache = createScopedMemoryCache<unknown>(CACHE_TTL_MS, 50)

function getCache(key: string) {
  return cache.get(key) ?? null
}
function setCache(key: string, data: unknown) {
  cache.set(key, data)
}

function extractLabel(labelObj: unknown): string | null {
  if (!labelObj || typeof labelObj !== 'object') return null
  const obj = labelObj as Record<string, unknown>
  const localized = obj.LocalizedLabels
  if (Array.isArray(localized) && localized.length > 0) {
    const first = localized[0] as Record<string, unknown>
    return typeof first.Label === 'string' ? first.Label : null
  }
  const user = obj.UserLocalizedLabel as Record<string, unknown> | undefined
  return typeof user?.Label === 'string' ? user.Label : null
}

function formatOptionSet(raw: Record<string, unknown>) {
  const options = Array.isArray(raw.Options)
    ? (raw.Options as Record<string, unknown>[]).map((opt) => ({
        value: opt.Value,
        label: extractLabel(opt.Label),
        color: typeof opt.Color === 'string' ? opt.Color : null,
        description: extractLabel(opt.Description),
      }))
    : []

  return {
    metadataId: raw.MetadataId,
    name: raw.Name,
    displayName: extractLabel(raw.DisplayName) || raw.Name,
    description: extractLabel(raw.Description),
    optionSetType: raw.OptionSetType,
    isManaged: raw.IsManaged,
    isCustomizable: (raw.IsCustomizable as Record<string, unknown> | undefined)?.Value ?? null,
    options,
    optionCount: options.length,
  }
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const instanceUrl = searchParams.get('instanceUrl')
    const forceRefresh = searchParams.get('refresh') === 'true'
    const managedFilter = searchParams.get('managed') // 'managed', 'unmanaged', or null for all

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
    }

    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }

    const cacheKey = scopeCacheKey('pp:dataverse:global-option-sets', session, {
      instanceUrl,
      managed: managedFilter || 'all',
    })
    if (!forceRefresh) {
      const cached = getCache(cacheKey)
      if (cached) {
        return Response.json(cached, {
          status: 200,
          headers: { 'Cache-Control': 'private, max-age=300' },
        })
      }
    }

    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) throw new Error('Failed to acquire Dataverse token')
    const base = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/GlobalOptionSetDefinitions`

    const qp = new URLSearchParams()
    qp.set('$select', 'MetadataId,Name,DisplayName,Description,OptionSetType,IsManaged,IsCustomizable')
    qp.set('$expand', 'Options')

    if (managedFilter === 'managed') {
      qp.set('$filter', 'IsManaged eq true')
    } else if (managedFilter === 'unmanaged') {
      qp.set('$filter', 'IsManaged eq false')
    }

    const apiUrl = `${base}?${qp.toString()}`

    const dvRes = await fetch(apiUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!dvRes.ok) {
      const errBody = await dvRes.json().catch(() => ({}))
      const isPermission = dvRes.status === 403
      return Response.json(
        {
          error: 'Dataverse API error (GlobalOptionSetDefinitions)',
          status: dvRes.status,
          details: errBody,
          hint: isPermission
            ? 'Assign System Administrator or System Customizer role to the application user.'
            : undefined,
        },
        { status: dvRes.status }
      )
    }

    const json = await dvRes.json()
    const raw: Record<string, unknown>[] = Array.isArray(json?.value) ? json.value : []
    const formatted = raw.map(formatOptionSet)

    // Sort: unmanaged (custom) first, then alphabetically by displayName
    formatted.sort((a, b) => {
      if (a.isManaged !== b.isManaged) return a.isManaged ? 1 : -1
      return (a.displayName as string || '').localeCompare(b.displayName as string || '')
    })

    const body = {
      value: formatted,
      count: formatted.length,
      customCount: formatted.filter((o) => !o.isManaged).length,
      managedCount: formatted.filter((o) => o.isManaged).length,
    }

    setCache(cacheKey, body)
    return Response.json(body, {
      status: 200,
      headers: { 'Cache-Control': 'private, max-age=300' },
    })
  } catch (e) {
    return toClientErrorResponse(e, {
      fallback: 'Failed to load global option sets',
      logPrefix: '[GlobalOptionSets] Error',
    })
  }
}
