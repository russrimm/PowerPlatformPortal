import { z } from 'zod'
import { SourceAvailabilitySchema } from './sourceAvailability'

export const SEARCH_SOURCE_LABELS = {
  users: 'Users', groups: 'Groups', devices: 'Devices', alerts: 'Alerts',
  roles: 'Roles', licenses: 'Licenses', mailboxes: 'Mailboxes',
  environments: 'Power Platform environments', foundry: 'Foundry resources',
  pages: 'Local pages', commands: 'Commands',
} as const

export const SearchAvailabilitySchema = z.object({
  complete: z.boolean(),
  resultLimitReached: z.boolean(),
  sources: z.record(z.enum(Object.keys(SEARCH_SOURCE_LABELS) as [keyof typeof SEARCH_SOURCE_LABELS, ...Array<keyof typeof SEARCH_SOURCE_LABELS>]), SourceAvailabilitySchema),
})
export type SearchAvailability = z.infer<typeof SearchAvailabilitySchema>
