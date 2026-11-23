'use client'
import { createContext, useContext, useState, useCallback, useMemo, ReactNode } from 'react'

type BreadcrumbContextType = {
  labelOverride: string | null
  setLabelOverride: (label: string | null) => void
}

const BreadcrumbContext = createContext<BreadcrumbContextType>({
  labelOverride: null,
  setLabelOverride: () => {},
})

// The setter is identity-stable, so pages that only publish a label use their own
// context and do not re-render when the label they set changes.
const BreadcrumbSetterContext = createContext<BreadcrumbContextType['setLabelOverride']>(() => {})

export function BreadcrumbOverrideProvider({ children }: { children: ReactNode }) {
  const [labelOverride, setLabelOverrideState] = useState<string | null>(null)
  const setLabelOverride = useCallback((label: string | null) => {
    setLabelOverrideState(label)
  }, [])
  const value = useMemo(() => ({ labelOverride, setLabelOverride }), [labelOverride, setLabelOverride])
  return (
    <BreadcrumbSetterContext.Provider value={setLabelOverride}>
      <BreadcrumbContext.Provider value={value}>
        {children}
      </BreadcrumbContext.Provider>
    </BreadcrumbSetterContext.Provider>
  )
}

export function useBreadcrumbOverride() {
  return useContext(BreadcrumbContext)
}

/** For callers that only set the label and never read it. */
export function useSetBreadcrumbLabel() {
  return useContext(BreadcrumbSetterContext)
}
