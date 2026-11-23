'use client'

import { useEffect, useState } from 'react'
import { safeJsonParse } from '@/lib/safeJson'

interface FlowCountCache {
  data: Record<string, number>
  timestamp: number
}

const MAX_AGE_MS = 24 * 60 * 60 * 1000

function isFlowCountCache(value: unknown): value is FlowCountCache {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (typeof v.timestamp !== 'number') return false
  if (!v.data || typeof v.data !== 'object' || Array.isArray(v.data)) return false
  for (const n of Object.values(v.data as Record<string, unknown>)) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return false
  }
  return true
}

export function useFlowCounts() {
  const [flowCounts, setFlowCounts] = useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return {}
    try {
      const parsed = safeJsonParse(localStorage.getItem('pp-flow-counts'), isFlowCountCache)
      if (parsed && Date.now() - parsed.timestamp < MAX_AGE_MS) {
        const nonZero: Record<string, number> = {}
        for (const [k, v] of Object.entries(parsed.data)) {
          if (v > 0) nonZero[k] = v
        }
        return nonZero
      }
    } catch (e) {
      console.error('Failed to load flow counts from localStorage:', e)
    }
    return {}
  })

  useEffect(() => {
    const nonZero: Record<string, number> = {}
    for (const [k, v] of Object.entries(flowCounts)) {
      if (v > 0) nonZero[k] = v
    }
    if (Object.keys(nonZero).length > 0) {
      try {
        localStorage.setItem('pp-flow-counts', JSON.stringify({ data: nonZero, timestamp: Date.now() }))
      } catch (e) {
        console.error('Failed to save flow counts to localStorage:', e)
      }
    }
  }, [flowCounts])

  return { flowCounts, setFlowCounts }
}
