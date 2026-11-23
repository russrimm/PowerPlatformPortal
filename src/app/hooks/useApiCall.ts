'use client'
import { useCallback, useEffect, useRef, useState } from 'react'

export interface ApiCallOptions {
  immediate?: boolean
  retryCount?: number
  retryDelay?: number
  timeout?: number
}

export interface ApiCallResult<T> {
  data: T | null
  loading: boolean
  error: string | null
  refetch: () => Promise<void>
  reset: () => void
}

export function useApiCall<T = unknown>(
  url: string | null, 
  options: ApiCallOptions = {}
): ApiCallResult<T> {
  const {
    immediate = true,
    retryCount = 3,
    retryDelay = 1000,
    timeout = 30000
  } = options

  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(immediate && !!url)
  const [error, setError] = useState<string | null>(null)
  
  const abortControllerRef = useRef<AbortController | null>(null)
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fetchData = useCallback(async (retryAttempt = 0): Promise<void> => {
    if (!url) return

    // Cancel any existing request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }

    // Create new abort controller
    abortControllerRef.current = new AbortController()
    const { signal } = abortControllerRef.current

    try {
      setLoading(true)
      setError(null)

      // Add timeout
      const timeoutId = setTimeout(() => {
        abortControllerRef.current?.abort()
      }, timeout)

      const response = await fetch(url, { 
        signal,
        headers: {
          'Content-Type': 'application/json'
        }
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        const errorMessage =
          errorData?.message ||
          errorData?.error?.message ||
          (typeof errorData?.details === 'string' ? errorData.details : null) ||
          (typeof errorData?.details?.message === 'string' ? errorData.details.message : null) ||
          (typeof errorData?.error === 'string' ? errorData.error : null)
        const err = new Error(
          errorMessage ||
          `HTTP ${response.status}: ${response.statusText}`
        )
        // Attach status so callers can skip retries for client errors
        ;(err as Error & { status?: number }).status = response.status
        throw err
      }

  const result: T = await response.json()
  setData(result as T)
      setError(null)
    } catch (err) {
      if (err instanceof Error) {
        if (err.name === 'AbortError') {
          return
        }

        // Don't retry client errors (4xx) — they won't succeed on retry
        const status = (err as Error & { status?: number }).status
        const isClientError = status !== undefined && status >= 400 && status < 500

        // Auth/permission/licensing errors (401/403) are expected and shown in the UI —
        // suppress the console noise so they don't look like bugs.
        if (!isClientError || (status !== 401 && status !== 403)) {
          console.error('API call failed:', err)
        }

        // Retry logic
        if (!isClientError && retryAttempt < retryCount && !signal.aborted) {
          retryTimeoutRef.current = setTimeout(() => {
            fetchData(retryAttempt + 1)
          }, retryDelay * Math.pow(2, retryAttempt)) // Exponential backoff
          return
        }

        setError(err.message)
      } else {
        setError('An unknown error occurred')
      }
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [url, retryCount, retryDelay, timeout])

  const reset = useCallback(() => {
    setData(null)
    setError(null)
    setLoading(false)
    
    // Cancel any pending requests or retries
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current)
    }
  }, [])

  useEffect(() => {
    if (immediate && url) {
      fetchData()
    }

    // Cleanup function
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }
      if (retryTimeoutRef.current) {
        clearTimeout(retryTimeoutRef.current)
      }
    }
  }, [fetchData, immediate, url])

  return {
    data,
    loading,
    error,
    refetch: () => fetchData(),
    reset
  }
}

// Specialized hook for paginated data
export interface PaginatedApiCallOptions extends ApiCallOptions {
  pageSize?: number
  autoLoad?: boolean
}

export interface PaginatedApiCallResult<T> extends ApiCallResult<T> {
  hasNextPage: boolean
  loadMore: () => Promise<void>
  currentPage: number
  totalCount?: number
}

export function usePaginatedApiCall<T = unknown>(
  baseUrl: string | null,
  options: PaginatedApiCallOptions = {}
): PaginatedApiCallResult<T> {
  const { pageSize = 50, autoLoad = true, ...apiOptions } = options
  
  const [currentPage, setCurrentPage] = useState(0)
  const [allData, setAllData] = useState<unknown[]>([])
  const [hasNextPage, setHasNextPage] = useState(false)
  const [totalCount, setTotalCount] = useState<number | undefined>()

  const url = baseUrl ? `${baseUrl}?$top=${pageSize}&$skip=${currentPage * pageSize}` : null

  const { data, loading, error, refetch } = useApiCall<T>(url, {
    ...apiOptions,
    immediate: autoLoad && currentPage === 0
  })

  useEffect(() => {
    if (data) {
      const responseData = data as unknown
      let newItems: unknown[] = []
      if (Array.isArray(responseData)) {
        newItems = responseData as unknown[]
      } else if (responseData && typeof responseData === 'object') {
        const rd = responseData as Record<string, unknown>
        const v = rd['value']
        const d = rd['data']
        if (Array.isArray(v)) newItems = v as unknown[]
        else if (Array.isArray(d)) newItems = d as unknown[]
        else newItems = [responseData]
      } else {
        newItems = []
      }
      
      if (currentPage === 0) {
        setAllData(newItems)
      } else {
        setAllData(prev => [...prev, ...newItems])
      }

      // Check for next page
      let hasNext = false
      if (responseData && typeof responseData === 'object') {
        const rd = responseData as Record<string, unknown>
        const odataNext = rd['@odata.nextLink']
        const nextLink = rd['nextLink']
        hasNext = (typeof odataNext === 'string' && odataNext.length > 0) ||
                  (typeof nextLink === 'string' && nextLink.length > 0)
      }
      const sizeSuggestsMore = Array.isArray(newItems) && newItems.length === pageSize
      setHasNextPage(!!(hasNext || sizeSuggestsMore))

      // Set total count if available
      if (responseData && typeof responseData === 'object') {
        const rd = responseData as Record<string, unknown>
        const countVal = rd['@odata.count']
        if (typeof countVal === 'number') {
          setTotalCount(countVal)
        } else if (typeof countVal === 'string' && !isNaN(Number(countVal))) {
          setTotalCount(Number(countVal))
        }
      }
    }
  }, [data, currentPage, pageSize])

  const loadMore = useCallback(async () => {
    if (hasNextPage && !loading) {
      setCurrentPage(prev => prev + 1)
    }
  }, [hasNextPage, loading])

  const resetPagination = useCallback(() => {
    setCurrentPage(0)
    setAllData([])
    setHasNextPage(false)
    setTotalCount(undefined)
  }, [])

  return {
    data: allData as T,
    loading,
    error,
    refetch: () => {
      resetPagination()
      return refetch()
    },
    reset: resetPagination,
    hasNextPage,
    loadMore,
    currentPage,
    totalCount
  }
}
