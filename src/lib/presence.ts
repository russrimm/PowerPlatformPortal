import { z } from 'zod'

export const PRESENCE_BATCH_SIZE = 100
export const PRESENCE_REFRESH_MS = 60_000
export const presenceIdSchema = z.string().uuid()
export const presenceIdsSchema = z.array(presenceIdSchema).min(1).max(PRESENCE_BATCH_SIZE)
export const presenceSchema = z.object({
  id: presenceIdSchema,
  availability: z.string().min(1).max(80),
  activity: z.string().min(1).max(80),
})
export const presenceResponseSchema = z.object({ value: z.array(presenceSchema).max(PRESENCE_BATCH_SIZE) })
export type UserPresenceData = z.infer<typeof presenceSchema>

const labels: Readonly<Record<string, string>> = {
  Available: 'Available',
  AvailableIdle: 'Available (idle)',
  Away: 'Away',
  BeRightBack: 'Be right back',
  Busy: 'Busy',
  BusyIdle: 'Busy (idle)',
  DoNotDisturb: 'Do not disturb',
  Offline: 'Offline',
  PresenceUnknown: 'Presence unknown',
}

export function presenceLabel(availability: string): string {
  return labels[availability] ?? 'Presence unknown'
}

export type PresenceKind = 'available' | 'busy' | 'doNotDisturb' | 'away' | 'offline' | 'unknown'

/** Maps a Graph availability value to the Teams status shape (green check, red, red bar, yellow clock, gray X). */
export function presenceKind(availability: string): PresenceKind {
  if (availability === 'Available' || availability === 'AvailableIdle') return 'available'
  if (availability === 'Busy' || availability === 'BusyIdle') return 'busy'
  if (availability === 'DoNotDisturb') return 'doNotDisturb'
  if (availability === 'Away' || availability === 'BeRightBack') return 'away'
  if (availability === 'Offline') return 'offline'
  return 'unknown'
}
