const AXIS_DATE_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' }
const AXIS_HOUR_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false, timeZone: 'UTC' }

/**
 * Formats a KQL `bin(timestamp, ...)` value for a chart axis.
 *
 * Application Insights bins are UTC instants, so formatting in the viewer's zone
 * moves daily bins to the previous calendar day west of UTC. Hourly bins keep their
 * time and are labeled UTC. Unparseable values are returned unchanged rather than
 * rendered as "Invalid Date".
 */
export function formatAxisDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const isDayBin = date.getUTCHours() === 0 && date.getUTCMinutes() === 0
  return isDayBin
    ? date.toLocaleDateString('en-US', AXIS_DATE_FORMAT)
    : `${date.toLocaleString('en-US', AXIS_HOUR_FORMAT)} UTC`
}
