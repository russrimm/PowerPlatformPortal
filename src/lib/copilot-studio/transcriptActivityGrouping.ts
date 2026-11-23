// Pure helpers for collapsing repeated transcript activities (e.g. dozens of consecutive
// `ToolCallTrace` / `ToolCallTrace:Started` / `ToolCallTrace:Completed` diagnostic events) into
// a single expandable group, so the Copilot Studio transcript viewer doesn't render one row per
// occurrence. Kept framework-free so the grouping logic can be unit tested independently of React.

export interface TranscriptActivity {
  [key: string]: unknown
  id?: string
  type?: string
  timestamp?: string | number
  from?: { id?: string; name?: string; role?: string | number }
  text?: string
  name?: string
  channelData?: { topicName?: string; escalated?: boolean }
  attachments?: Array<{ contentType?: string; content?: unknown; [key: string]: unknown }>
}

export interface TranscriptActivityRun {
  key: string
  activities: TranscriptActivity[]
}

const MAX_ACTIVITY_RESPONSE_BYTES = 750_000
const MAX_ACTIVITY_STRING_LENGTH = 16_000

export class TranscriptActivitiesTooLargeError extends Error {}

function truncateActivityStrings(value: unknown, maximumLength: number): unknown {
  if (typeof value === 'string') {
    return value.length > maximumLength
      ? `${value.slice(0, maximumLength)}… [truncated]`
      : value
  }
  if (Array.isArray(value)) return value.map((item) => truncateActivityStrings(item, maximumLength))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, truncateActivityStrings(item, maximumLength)])
    )
  }
  return value
}

export function boundTranscriptActivities(activities: TranscriptActivity[]): TranscriptActivity[] {
  let maximumLength = MAX_ACTIVITY_STRING_LENGTH
  let bounded = activities.map((activity) => truncateActivityStrings(activity, maximumLength) as TranscriptActivity)
  const encoder = new TextEncoder()
  let size = encoder.encode(JSON.stringify(bounded)).byteLength

  while (maximumLength > 1 && size > MAX_ACTIVITY_RESPONSE_BYTES) {
    maximumLength = Math.floor(maximumLength / 2)
    bounded = activities.map((activity) => truncateActivityStrings(activity, maximumLength) as TranscriptActivity)
    size = encoder.encode(JSON.stringify(bounded)).byteLength
  }
  if (size > MAX_ACTIVITY_RESPONSE_BYTES) throw new TranscriptActivitiesTooLargeError()

  return bounded
}

/**
 * Determines whether an activity renders as a centered system/event pill (as opposed to a chat
 * bubble). Only activities that satisfy this predicate are eligible to be grouped together.
 */
export function isEventActivity(activity: TranscriptActivity): boolean {
  const role = activity.from?.role
  const isUser = role === 'user' || role === 1
  const isBot = role === 'bot' || role === 0
  const isSystem = !isUser && !isBot
  const text = activity.text?.trim()
  const isHandoff = activity.type === 'handoff' || activity.channelData?.escalated
  return isSystem || activity.type === 'event' || activity.type === 'typing' || (!text && !isHandoff && activity.type !== 'message')
}

/** Label shown inside the event pill for a single activity. */
export function eventLabel(activity: TranscriptActivity): string {
  return activity.name ?? activity.type ?? 'event'
}

export function isActivityRun(item: TranscriptActivity | TranscriptActivityRun): item is TranscriptActivityRun {
  return Array.isArray((item as TranscriptActivityRun).activities)
}

/**
 * Collapses consecutive runs of the same event activity into a single group. Chat messages
 * (user/bot text) are never grouped — only system/event pills that share the same name-or-type
 * back to back, and only when there are 2 or more in a row.
 */
export function groupRepeatedActivities(
  activities: TranscriptActivity[]
): (TranscriptActivity | TranscriptActivityRun)[] {
  const result: (TranscriptActivity | TranscriptActivityRun)[] = []
  let i = 0
  while (i < activities.length) {
    const activity = activities[i]
    if (!isEventActivity(activity)) {
      result.push(activity)
      i += 1
      continue
    }
    const key = eventLabel(activity)
    let j = i + 1
    while (j < activities.length && isEventActivity(activities[j]) && eventLabel(activities[j]) === key) {
      j += 1
    }
    const run = activities.slice(i, j)
    result.push(run.length > 1 ? { key, activities: run } : run[0])
    i = j
  }
  return result
}
