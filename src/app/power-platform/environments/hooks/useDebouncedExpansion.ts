'use client'

import { useCallback, useRef } from 'react'

export function useDebouncedExpansion(
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
  delay = 150
): (key: string) => void {
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  return useCallback(
    (key: string) => {
      if (expandTimer.current) clearTimeout(expandTimer.current)
      expandTimer.current = setTimeout(() => {
        setExpanded(prev => {
          if (prev[key]) return { ...prev, [key]: false }
          return { [key]: true }
        })
      }, delay)
    },
    [setExpanded, delay]
  )
}
