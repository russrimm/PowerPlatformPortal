/**
 * Utility functions for Power Platform Environments page
 */

/**
 * Formats team type code to human-readable label.
 * @param val - The team type code (0-3)
 * @returns Human-readable team type label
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
 * @param duration - ISO 8601 duration (e.g., 'P7D', 'P30D', 'P1Y')
 * @returns Formatted duration (e.g., '7 days', '30 days', '1 year')
 */
export function formatRetentionPeriod(duration?: string): string {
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
 * Formats bytes to human-readable size.
 * @param bytes - Number of bytes
 * @returns Formatted size string (e.g., '1.5 GB', '500 MB')
 */
export function formatBytes(bytes?: number): string {
  if (!bytes || bytes === 0) return '0 B'
  
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  const value = bytes / Math.pow(1024, i)
  
  return `${value.toFixed(2)} ${sizes[i]}`
}

/**
 * Formats a number with commas for thousands.
 * @param num - Number to format
 * @returns Formatted number string
 */
export function formatNumber(num?: number): string {
  if (num === undefined || num === null) return '0'
  return num.toLocaleString()
}

/**
 * Truncates text to a maximum length with ellipsis.
 * @param text - Text to truncate
 * @param maxLength - Maximum length before truncation
 * @returns Truncated text
 */
export function truncateText(text: string, maxLength: number): string {
  if (!text || text.length <= maxLength) return text
  return text.substring(0, maxLength) + '...'
}

/**
 * Safely parses JSON with fallback.
 * @param json - JSON string to parse
 * @param fallback - Fallback value if parsing fails
 * @returns Parsed object or fallback
 */
export function safeJsonParse<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T
  } catch {
    return fallback
  }
}

/**
 * Debounces a function call.
 * @param func - Function to debounce
 * @param wait - Wait time in milliseconds
 * @returns Debounced function
 */
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout | null = null
  
  return function executedFunction(...args: Parameters<T>) {
    const later = () => {
      timeout = null
      func(...args)
    }
    
    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(later, wait)
  }
}
