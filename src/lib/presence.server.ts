import 'server-only'
import { z } from 'zod'
import type { GraphClient } from '@/lib/graphClient'
import { presenceIdsSchema, presenceResponseSchema } from '@/lib/presence'

const directoryUsersSchema = z.object({
  value: z.array(z.object({
    id: z.string().uuid(),
    '@odata.type': z.literal('#microsoft.graph.user'),
  })).max(100),
  '@odata.nextLink': z.never().optional(),
})

function invalidProviderResponse(): never {
  throw Object.assign(new Error('Invalid presence provider response'), { status: 502 })
}

/** Revalidate tenant-local user existence with the same delegated client, on every read. */
export async function readUserPresences(client: GraphClient, input: string[]) {
  const ids = [...new Set(presenceIdsSchema.parse(input).map(id => id.toLowerCase()))]
  // Same getByIds contract as the existing user-lookup route, but validated and
  // confined to this authorized directory; no display names or profiles returned.
  const directory = directoryUsersSchema.safeParse(await client.api('/directoryObjects/getByIds').post({ ids, types: ['user'] }))
  if (!directory.success) invalidProviderResponse()
  const authorized = directory.data.value.map(item => item.id.toLowerCase())
  if (new Set(authorized).size !== authorized.length || authorized.some(id => !ids.includes(id))) invalidProviderResponse()
  if (!authorized.length) return { value: [] }
  const result = presenceResponseSchema.safeParse(
    await client.api('/communications/getPresencesByUserId').post({ ids: authorized }),
  )
  if (!result.success) invalidProviderResponse()
  const returned = result.data.value.map(item => item.id.toLowerCase())
  if (new Set(returned).size !== returned.length || returned.some(id => !authorized.includes(id))) invalidProviderResponse()
  return { value: result.data.value }
}
