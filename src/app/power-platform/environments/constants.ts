/**
 * Constants for Power Platform Environments page
 */

// Timing constants
export const DEBOUNCE_DELAY_MS = 500
export const EXPANSION_DEBOUNCE_DELAY = 150
export const FLOW_COUNT_CACHE_MAX_AGE = 24 * 60 * 60 * 1000 // 24 hours

// Pagination constants
export const PAGINATION_THRESHOLD = 50
export const ITEMS_PER_PAGE = 50
export const TEAMS_PAGE_SIZE = 10

// Storage constants
export const STORAGE_CHART_MAX_MULTIPLIER = 8
export const STORAGE_CHART_ROUND_TO_MB = 100
export const LARGE_STORAGE_THRESHOLD_MB = 1000

// UI constants
export const SKELETON_CARD_COUNT = 6

// Environment flag
export const isDevelopment = process.env.NODE_ENV === 'development'

// Chart colors
export const CHART_COLORS = {
  storage: ['#8b5cf6', '#ec4899', '#06b6d4'],
  environmentTypes: {
    Production: { bg: 'bg-emerald-600 dark:bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400' },
    Sandbox: { bg: 'bg-orange-600 dark:bg-orange-500', text: 'text-orange-600 dark:text-orange-400' },
    Developer: { bg: 'bg-portal-accent-teal-solid dark:bg-portal-accent-teal-chart', text: 'text-portal-accent-teal-fg' },
    Teams: { bg: 'bg-portal-accent-cyan-solid dark:bg-portal-accent-cyan-chart', text: 'text-portal-accent-cyan-fg' },
    Trial: { bg: 'bg-red-600 dark:bg-red-500', text: 'text-red-600 dark:text-red-400' }
  }
} as const

// Pie chart colors for Resource Analytics charts
export const PIE_COLORS = [
  '#6366f1', 
  '#8b5cf6', 
  '#ec4899', 
  '#f43f5e', 
  '#f97316', 
  '#eab308', 
  '#84cc16', 
  '#22c55e', 
  '#14b8a6', 
  '#06b6d4'
] as const
