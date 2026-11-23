/**
 * Custom hook for managing filter, search, and sort states
 */

import { useState } from 'react'

export function useFilterStates() {
  // Search query for filtering environments by name
  const [envSearch, setEnvSearch] = useState('')
  
  // Environment type filter
  const [envTypeFilter, setEnvTypeFilter] = useState('all')
  
  // Sort option: 'name', 'storage', 'type'
  const [sortBy, setSortBy] = useState('default')
  
  // Flows modal filters
  const [flowsSearch, setFlowsSearch] = useState('')
  const [flowsSortBy, setFlowsSortBy] = useState('name') // 'name', 'state', 'created', 'modified'
  const [flowsSortDir, setFlowsSortDir] = useState<'asc' | 'desc'>('asc')
  
  // Apps modal filters
  const [appsSearch, setAppsSearch] = useState('')
  const [appsSortBy, setAppsSortBy] = useState('name') // 'name', 'created', 'modified'
  const [appsSortDir, setAppsSortDir] = useState<'asc' | 'desc'>('asc')
  
  // Power Pages search
  const [powerPagesSearch, setPowerPagesSearch] = useState('')
  
  // Inventory modal filters
  const [inventorySearchTerm, setInventorySearchTerm] = useState('')
  const [inventorySortBy, setInventorySortBy] = useState('count')
  const [inventorySortDir, setInventorySortDir] = useState<'asc' | 'desc'>('desc')
  
  // Conversation search
  const [conversationSearch, setConversationSearch] = useState('')

  // Environment Details view mode: 'card' (grid tiles) or 'list' (compact rows)
  const [envViewMode, setEnvViewModeState] = useState<'card' | 'list'>(() => {
    if (typeof window === 'undefined') return 'card'
    const stored = window.localStorage.getItem('envDetailsViewMode')
    return stored === 'list' ? 'list' : 'card'
  })
  const setEnvViewMode = (mode: 'card' | 'list') => {
    setEnvViewModeState(mode)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('envDetailsViewMode', mode)
    }
  }

  return {
    envSearch,
    setEnvSearch,
    envTypeFilter,
    setEnvTypeFilter,
    sortBy,
    setSortBy,
    envViewMode,
    setEnvViewMode,
    flowsSearch,
    setFlowsSearch,
    flowsSortBy,
    setFlowsSortBy,
    flowsSortDir,
    setFlowsSortDir,
    appsSearch,
    setAppsSearch,
    appsSortBy,
    setAppsSortBy,
    appsSortDir,
    setAppsSortDir,
    powerPagesSearch,
    setPowerPagesSearch,
    inventorySearchTerm,
    setInventorySearchTerm,
    inventorySortBy,
    setInventorySortBy,
    inventorySortDir,
    setInventorySortDir,
    conversationSearch,
    setConversationSearch
  }
}
