/**
 * Formatting utility functions for Power Platform Environments
 */

/**
 * Formats team type code to human-readable label.
 * @param {number|string} val - The team type code (0-3)
 * @returns {string} Human-readable team type label
 */
export function formatTeamType(val: number | string): string {
  const v = Number(val)
  switch (v) {
    case 0: return 'Owner'
    case 1: return 'Access'
    case 2: return 'Microsoft Entra ID Security Group'
    case 3: return 'Microsoft Entra ID Office Group'
    default: return v === v && val != null ? String(val) : '-'
  }
}

/**
 * Formats ISO 8601 duration format to human-readable format.
 * @param {string} duration - ISO 8601 duration (e.g., 'P7D', 'P30D', 'P1Y')
 * @returns {string} Formatted duration (e.g., '7 days', '30 days', '1 year')
 */
export function formatRetentionPeriod(duration?: string | null): string {
  if (!duration || typeof duration !== 'string') return duration || '-'
  
  // Match pattern like P7D, P30D, P1Y, etc.
  const match = duration.match(/^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?$/)
  if (!match) return duration // Return as-is if not recognized format
  
  const [, years, months, days] = match
  const parts: string[] = []
  
  if (years) parts.push(`${years} ${parseInt(years) === 1 ? 'year' : 'years'}`)
  if (months) parts.push(`${months} ${parseInt(months) === 1 ? 'month' : 'months'}`)
  if (days) parts.push(`${days} ${parseInt(days) === 1 ? 'day' : 'days'}`)
  
  return parts.length > 0 ? parts.join(', ') : duration
}

/**
 * Formats bytes into a human-readable string with auto-conversion to GB.
 * @param bytes - The number of bytes to format (in MB)
 * @param units - Optional override for the target unit ('MB' or 'GB')
 * @returns Formatted string with unit suffix, or 'N/A' if invalid
 */
export function formatBytes(bytes: number | null | undefined, units?: string): string {
  if (bytes == null) return 'N/A'
  const num = Number(bytes)
  if (Number.isNaN(num)) return 'N/A'
  
  // If units explicitly specified, use that
  if (units === 'GB') {
    const gb = num / 1024
    return gb >= 1 ? `${gb.toFixed(2)} GB` : `${num.toFixed(0)} MB`
  }
  
  if (units === 'MB') {
    return `${num.toFixed(0)} MB`
  }
  
  // Auto-convert: If >= 1000 MB, display as GB
  if (num >= 1000) {
    const gb = num / 1024
    return `${gb.toFixed(2)} GB`
  }
  
  return `${num.toFixed(0)} MB`
}
