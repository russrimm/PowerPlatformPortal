import { unstable_cache } from 'next/cache'
import { NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { BuiltInPowerPlatformRoles, getPowerPlatformTokenForUser, proxyRbacRequest } from '../role-assignments/_shared'

interface RoleDefinitionsResponse {
  value?: Array<Record<string, unknown>>
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Acquire PP token OUTSIDE the cache to avoid calling cookies() inside unstable_cache
    const ppToken = await getPowerPlatformTokenForUser()

    const fetchDefinitions = unstable_cache(
      async (token: string) => {
        const response = await proxyRbacRequest({
          method: 'GET',
          path: '/authorization/roleDefinitions',
          token,
        })

        if (!response.ok) {
          const text = await response.text()
          throw new Error(`Role definitions fetch failed: ${response.status} ${text}`)
        }

        const data = (await response.json()) as RoleDefinitionsResponse
        const existing = Array.isArray(data.value) ? data.value : []

        const merged = [...existing]
        for (const builtIn of BuiltInPowerPlatformRoles) {
          const present = merged.some(
            (role) =>
              (role.roleDefinitionId as string | undefined) === builtIn.roleDefinitionId
          )
          if (!present) {
            merged.push({
              roleDefinitionId: builtIn.roleDefinitionId,
              roleDefinitionName: builtIn.roleDefinitionName,
              scopeTemplate: builtIn.scopeTemplate,
              isBuiltInRoleCatalog: true,
            })
          }
        }
        return { value: merged }
      },
      ['power-platform:role-definitions'],
      { revalidate: 3600, tags: ['power-platform:role-definitions'] }
    )

    const result = await fetchDefinitions(ppToken)
    return NextResponse.json(result)
  } catch (error) {
    console.error('Error listing role definitions:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
