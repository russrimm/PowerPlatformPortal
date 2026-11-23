/**
 * Shared utility functions for the application
 * Consolidates duplicate code from multiple components
 */

import { csvTextCell } from '@/lib/exportUtils'

/**
 * Merge class names with Tailwind CSS classes
 * Simple implementation without external dependencies
 * @param {...(string|undefined|null|false)} inputs - Class names to merge
 * @returns {string} Merged class names
 */
export function cn(...inputs: (string | undefined | null | false)[]): string {
  return inputs.filter(Boolean).join(' ')
}

/**
 * Format Power Platform resource type names to friendly display names
 * @param {string} type - Resource type string (e.g., 'microsoft.flow/cloudflows')
 * @returns {string} Formatted display name
 */
export function formatResourceType(type: string | null | undefined): string {
  if (!type) return '—'
  
  // Extract the last part after the last slash
  const parts = type.split('/')
  const lastPart = parts[parts.length - 1]
  
  // Convert to friendly names
  const nameMap: Record<string, string> = {
    'cloudflows': 'Cloud Flows',
    'modeldrivenapps': 'Model-Driven Apps',
    'agents': 'Copilot Studio Agents',
    'canvasapps': 'Canvas Apps',
    'environments': 'Environments',
    'agentflows': 'Agent Flows',
    'environmentgroups': 'Environment Groups',
    'connections': 'Connections',
    'connectors': 'Connectors',
    'solutions': 'Solutions',
    'tables': 'Tables'
  }
  
  return nameMap[lastPart.toLowerCase()] || lastPart.split(/(?=[A-Z])/).join(' ').replace(/^./, str => str.toUpperCase())
}

/**
 * Format a date string or Date object to a localized string
 * Uses Intl.DateTimeFormat for better performance with caching
 * @param {string|Date|null|undefined} date - The date to format
 * @param {string} fallback - The fallback string if date is invalid (default: '-')
 * @returns {string} Formatted date string or fallback
 */
const dateTimeFormatter = typeof Intl !== 'undefined' 
  ? new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    })
  : null

export function formatDate(date: string | Date | null | undefined, fallback: string = '-'): string {
  if (!date) return fallback
  try {
    const dateObj = date instanceof Date ? date : new Date(date)
    if (isNaN(dateObj.getTime())) return fallback
    return dateTimeFormatter ? dateTimeFormatter.format(dateObj) : dateObj.toLocaleString()
  } catch {
    return fallback
  }
}

/**
 * Format a date string or Date object to a localized date only (no time)
 * Uses Intl.DateTimeFormat for better performance with caching
 * @param {string|Date|null|undefined} date - The date to format
 * @param {string} fallback - The fallback string if date is invalid (default: '-')
 * @returns {string} Formatted date string or fallback
 */
const dateFormatter = typeof Intl !== 'undefined'
  ? new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric'
    })
  : null

// A bare "YYYY-MM-DD" value (no time component) is parsed by `new Date()` as
// UTC midnight. Formatting that instant in the viewer's local zone can shift
// it to the previous or next calendar day, so date-only strings are always
// formatted in UTC below instead.
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const dateOnlyFormatter = typeof Intl !== 'undefined'
  ? new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC'
    })
  : null

export function formatDateOnly(date: string | Date | null | undefined, fallback: string = '-'): string {
  if (!date) return fallback
  try {
    const isDateOnly = typeof date === 'string' && DATE_ONLY_RE.test(date)
    const dateObj = date instanceof Date ? date : new Date(date)
    if (isNaN(dateObj.getTime())) return fallback
    if (isDateOnly) {
      return dateOnlyFormatter ? dateOnlyFormatter.format(dateObj) : dateObj.toISOString().slice(0, 10)
    }
    return dateFormatter ? dateFormatter.format(dateObj) : dateObj.toLocaleDateString()
  } catch {
    return fallback
  }
}

/**
 * Convert an array of objects to CSV format
 * @param {Array<Object>} rows - Array of data objects
 * @param {Array<{key: string, label: string}>} columns - Column definitions
 * @returns {string} CSV formatted string
 */
export function toCSV(rows: any[], columns: Array<{ key: string; label: string }>): string {
  const header = columns.map(col => col.label).join(',')
  const csvRows = rows.map(row =>
    columns.map(col => {
      const val = row[col.key]
      if (val === undefined || val === null) return ''
      if (typeof val === 'string') return csvTextCell(val)
      return val
    }).join(',')
  )
  return [header, ...csvRows].join('\r\n')
}

/**
 * Download a string as a file
 * @param {string} content - The file content
 * @param {string} filename - The filename to download
 * @param {string} mimeType - The MIME type (default: 'text/csv')
 */
export function downloadFile(content: string, filename: string, mimeType: string = 'text/csv'): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

/**
 * Copy text to clipboard with fallback support
 * @param {string} text - The text to copy
 * @returns {Promise<boolean>} True if successful, false otherwise
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    } else {
      // Fallback for older browsers or non-secure contexts
      const textArea = document.createElement('textarea')
      textArea.value = text
      textArea.style.position = 'fixed'
      textArea.style.left = '-999999px'
      document.body.appendChild(textArea)
      textArea.select()
      try {
        document.execCommand('copy')
        document.body.removeChild(textArea)
        return true
      } catch {
        document.body.removeChild(textArea)
        return false
      }
    }
  } catch {
    return false
  }
}

/**
 * Debounce a function call with proper cleanup
 * @param {Function} func - The function to debounce
 * @param {number} wait - The wait time in milliseconds
 * @returns {Function} Debounced function with cancel method
 */
export function debounce<T extends (...args: any[]) => any>(func: T, wait: number): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout> | undefined
  
  const debounced = function(...args: Parameters<T>) {
    clearTimeout(timeout)
    timeout = setTimeout(() => func(...args), wait)
  }
  
  // Add cancel method for cleanup
  debounced.cancel = () => {
    clearTimeout(timeout)
  }
  
  return debounced
}

/**
 * Throttle a function call
 * @param {Function} func - The function to throttle
 * @param {number} limit - The time limit in milliseconds
 * @returns {Function} Throttled function
 */
export function throttle<T extends (...args: any[]) => any>(func: T, limit: number): (...args: Parameters<T>) => void {
  let inThrottle: boolean
  return function(...args: Parameters<T>) {
    if (!inThrottle) {
      func(...args)
      inThrottle = true
      setTimeout(() => inThrottle = false, limit)
    }
  }
}

/**
 * Format bytes to human-readable size
 * Optimized with lookup table for better performance
 * @param {number} bytes - The number of bytes
 * @param {number} decimals - Number of decimal places (default: 2)
 * @returns {string} Formatted size string (e.g., "1.5 MB")
 */
const SIZE_UNITS = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB']
const SIZE_BASE = 1024

export function formatBytes(bytes: number, decimals: number = 2): string {
  if (!bytes || bytes === 0) return '0 Bytes'
  
  const dm = decimals < 0 ? 0 : decimals
  const i = Math.floor(Math.log(bytes) / Math.log(SIZE_BASE))
  
  return `${parseFloat((bytes / Math.pow(SIZE_BASE, i)).toFixed(dm))} ${SIZE_UNITS[i]}`
}

/**
 * Format a large number with commas
 * @param {number} num - The number to format
 * @returns {string} Formatted number string (e.g., "1,234,567")
 */
export function formatNumber(num: number): string {
  if (num === null || num === undefined) return '-'
  return num.toLocaleString()
}

/**
 * Truncate a string to a maximum length with ellipsis
 * @param {string} str - The string to truncate
 * @param {number} maxLength - Maximum length (default: 50)
 * @returns {string} Truncated string with ellipsis if needed
 */
export function truncate(str: string, maxLength: number = 50): string {
  if (!str || str.length <= maxLength) return str
  return str.substring(0, maxLength) + '...'
}

/**
 * Check if a value is empty (null, undefined, empty string, empty array, or empty object)
 * Optimized with early returns for better performance
 * @param {*} value - The value to check
 * @returns {boolean} True if empty, false otherwise
 */
export function isEmpty(value: any): boolean {
  if (value == null) return true // Handles both null and undefined
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

/**
 * Sleep for a specified number of milliseconds
 * @param {number} ms - Milliseconds to sleep
 * @returns {Promise<void>}
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Safely parse JSON with fallback
 * @param {string} jsonString - The JSON string to parse
 * @param {*} fallback - Fallback value if parsing fails (default: null)
 * @returns {*} Parsed object or fallback
 */
export function safeJsonParse<T = any>(jsonString: string, fallback: T | null = null): T | null {
  try {
    return JSON.parse(jsonString)
  } catch {
    return fallback
  }
}

/**
 * Base64 encode an object
 * @param {Object} obj - The object to encode
 * @returns {string} Base64 encoded string
 */
export function encodeB64(obj: any): string {
  return Buffer.from(JSON.stringify(obj), 'utf-8').toString('base64')
}

/**
 * Base64 decode to an object
 * @param {string} b64 - The base64 string to decode
 * @returns {Object|null} Decoded object or null if invalid
 */
export function decodeB64<T = any>(b64: string): T | null {
  if (!b64) return null
  try {
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf-8'))
  } catch {
    return null
  }
}

/**
 * Group an array of objects by a key
 * @param {Array<Object>} array - Array to group
 * @param {string|Function} key - Key to group by (string property name or function)
 * @returns {Object} Grouped object with keys as group names
 */
export function groupBy<T>(array: readonly T[], key: keyof T | ((item: T) => string)): Record<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of array) {
    const groupKey = typeof key === 'function' ? key(item) : String(item[key])
    const group = groups.get(groupKey)
    if (group) {
      group.push(item)
    } else {
      groups.set(groupKey, [item])
    }
  }
  return Object.fromEntries(groups)
}

/**
 * Remove duplicates from array (optimized with Set)
 * @param {Array} array - Array with potential duplicates
 * @param {Function} keyFn - Optional key function for objects
 * @returns {Array} Array with duplicates removed
 */
export function unique<T>(array: T[], keyFn?: (item: T) => any): T[] {
  if (!keyFn) {
    return [...new Set(array)]
  }
  
  const seen = new Set()
  return array.filter(item => {
    const key = keyFn(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Chunk an array into smaller arrays
 * @param {Array} array - Array to chunk
 * @param {number} size - Chunk size
 * @returns {Array<Array>} Array of chunks
 */
export function chunk<T>(array: T[], size: number): T[][] {
  const chunks = []
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size))
  }
  return chunks
}

/**
 * Flatten a nested array
 * @param {Array} array - Nested array
 * @param {number} depth - Depth to flatten (default: Infinity)
 * @returns {Array} Flattened array
 */
export function flatten<T>(array: any[], depth: number = Infinity): T[] {
  if (depth === 0) return array
  return array.reduce((acc, val) => {
    return acc.concat(Array.isArray(val) ? flatten(val, depth - 1) : val)
  }, [])
}

/**
 * Create a range of numbers
 * @param {number} start - Start number
 * @param {number} end - End number (exclusive)
 * @param {number} step - Step size (default: 1)
 * @returns {Array<number>} Array of numbers
 */
export function range(start: number, end: number, step: number = 1): number[] {
  const result = []
  if (step > 0) {
    for (let i = start; i < end; i += step) {
      result.push(i)
    }
  } else {
    for (let i = start; i > end; i += step) {
      result.push(i)
    }
  }
  return result
}

/**
 * Clamp a number between min and max
 * @param {number} value - Value to clamp
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number} Clamped value
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/**
 * Retry a function with exponential backoff
 * @param {Function} fn - Async function to retry
 * @param {Object} options - Retry options
 * @returns {Promise} Result of the function
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: {
    maxRetries?: number;
    initialDelay?: number;
    maxDelay?: number;
    backoffFactor?: number;
    onRetry?: (error: any, attempt: number) => void;
  } = {}
): Promise<T> {
  const {
    maxRetries = 3,
    initialDelay = 1000,
    maxDelay = 10000,
    backoffFactor = 2,
    onRetry = () => {}
  } = options
  
  let lastError
  let delay = initialDelay
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      
      if (attempt < maxRetries) {
        onRetry(error, attempt + 1)
        await sleep(Math.min(delay, maxDelay))
        delay *= backoffFactor
      }
    }
  }
  
  throw lastError
}

/**
 * Compose multiple functions from right to left
 * @param {...Function} fns - Functions to compose
 * @returns {Function} Composed function
 */
export function compose<T>(...fns: Array<(arg: T) => T>): (arg: T) => T {
  return (arg) => fns.reduceRight((acc, fn) => fn(acc), arg)
}

/**
 * Pipe multiple functions from left to right
 * @param {...Function} fns - Functions to pipe
 * @returns {Function} Piped function
 */
export function pipe<T>(...fns: Array<(arg: T) => T>): (arg: T) => T {
  return (arg) => fns.reduce((acc, fn) => fn(acc), arg)
}

/**
 * Partition an array into two arrays based on a predicate
 * @param {Array} array - Array to partition
 * @param {Function} predicate - Predicate function
 * @returns {Array<Array>} [passing, failing] arrays
 */
export function partition<T>(array: T[], predicate: (item: T, index: number, arr: T[]) => boolean): [T[], T[]] {
  const passing = []
  const failing = []
  
  for (let i = 0; i < array.length; i++) {
    if (predicate(array[i], i, array)) {
      passing.push(array[i])
    } else {
      failing.push(array[i])
    }
  }
  
  return [passing, failing]
}

/**
 * Zip multiple arrays together
 * @param {...Array} arrays - Arrays to zip
 * @returns {Array} Zipped array
 */
export function zip<T>(...arrays: T[][]): T[][] {
  const minLength = Math.min(...arrays.map(arr => arr.length))
  const result = []
  
  for (let i = 0; i < minLength; i++) {
    result.push(arrays.map(arr => arr[i]))
  }
  
  return result
}
