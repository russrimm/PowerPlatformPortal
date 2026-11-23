'use client'

import { ReactNode } from 'react'
import { SWRConfig } from 'swr'
import { onErrorRetryWithBackoff, shouldRetryApiError } from '@/lib/apiRetryPolicy'

/**
 * Global SWR configuration provider
 * Wraps the application to provide consistent caching behavior
 */
export default function SWRProvider({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        // Global options
        revalidateOnFocus: false, // Don't refetch when window regains focus
        revalidateOnReconnect: true, // Refetch when internet reconnects
        dedupingInterval: 5000, // Dedupe identical requests within 5 seconds
        focusThrottleInterval: 60000, // Throttle focus revalidation to 1 minute
        errorRetryCount: 3, // Retry failed requests 3 times
        errorRetryInterval: 5000, // 5 seconds between retries (bounded exponential backoff below)
        // Don't retry requests that cannot succeed unmodified (400/401/403/404/409/422,
        // or noRetry/consentRequired/notConfigured); do retry transient failures
        // (network errors, 408, 429, 5xx), honoring Retry-After when present.
        shouldRetryOnError: shouldRetryApiError,
        onErrorRetry: onErrorRetryWithBackoff,
        keepPreviousData: true, // Keep showing old data while loading new
        
        // Show error in development (but filter out expected auth errors)
        onError: (error, key) => {
          if (process.env.NODE_ENV === 'development') {
            const normalizeStatus = (candidate: unknown): number | undefined => {
              if (typeof candidate === 'number') return candidate
              if (typeof candidate === 'object' && candidate && 'status' in candidate) {
                const v = (candidate as { status?: unknown }).status
                return typeof v === 'number' ? v : undefined
              }
              return undefined
            }

            const status = normalizeStatus(error) ?? normalizeStatus((error as { response?: unknown })?.response)

            const extractInfo = (): unknown => {
              if (typeof error === 'object' && error && 'info' in error) {
                return (error as { info?: unknown }).info
              }
              if (typeof error === 'object' && error && 'message' in error) {
                return (error as { message?: unknown }).message
              }
              return error
            }

            const errorInfo = extractInfo()
            let parsedInfo: any = null
            if (typeof errorInfo === 'string') {
              try {
                parsedInfo = JSON.parse(errorInfo)
              } catch {
                parsedInfo = null
              }
            }

            const keyValue: unknown = key
            const keyAsString =
              typeof keyValue === 'string'
                ? keyValue
                : Array.isArray(keyValue)
                  ? keyValue.map((k) => String(k)).join('::')
                  : keyValue
                    ? String(keyValue)
                    : ''

            // Suppress when the error value is the API key/URL itself (string primitive or String object).
            // This happens in edge cases where SWR propagates the key as the error (e.g., no-op fetcher,
            // aborted requests, or String object instances created by third-party libs).
            const errorAsString = String(error)
            // Check errorAsString === keyAsString first, without a type-guard, so cross-realm String
            // objects (different iframe / webpack chunk context) and Proxy wrappers are also caught.
            if (errorAsString === keyAsString) {
              return
            }
            if (
              (typeof error === 'string' || error instanceof String) &&
              errorAsString.includes('/api/')
            ) {
              return
            }
            // Also suppress when an Error object's message or info is just the API path (same root cause).
            const errorObjectMessage =
              typeof error === 'object' && error !== null && 'message' in error
                ? String((error as { message?: unknown }).message)
                : ''
            if (errorObjectMessage && errorObjectMessage.startsWith('/api/')) {
              return
            }
            const errorObjectInfo =
              typeof error === 'object' && error !== null && 'info' in error
                ? String((error as { info?: unknown }).info)
                : ''
            if (errorObjectInfo && errorObjectInfo.startsWith('/api/')) {
              return
            }
            
            // Don't log expected authentication/authorization errors
            const isAuthError =
              status === 401 ||
              status === 403 ||
              parsedInfo?.requiresAuth ||
              // Graph endpoints that return permissionError: true need Graph admin consent —
              // treat identically to 403 (not a bug, just a tenant configuration gap)
              parsedInfo?.permissionError === true
            
            // Don't log transient/rate-limit errors
            const isTransientError =
              status === 503 ||
              status === 504 ||
              status === 429 ||
              parsedInfo?.transient === true

            // Don't log known tenant/permission issues (e.g., Analytics API not enabled)
            // Concatenate all available error fields so patterns are matched regardless of which
            // field the route chose to put the descriptive error text in.
            const errorText = [
              typeof errorInfo === 'string' ? errorInfo : '',
              typeof parsedInfo?.error === 'string' ? parsedInfo.error : '',
              typeof parsedInfo?.rawError === 'string' ? parsedInfo.rawError : '',
              typeof parsedInfo?.details === 'string' ? parsedInfo.details : '',
            ].join(' ')

            // Don't log errors from integrations that are not configured / not available.
            // Check both the parsed body (parsedInfo.notConfigured) and the raw errorText as a
            // fallback for cases where the error object's .info property is unavailable or the
            // JSON string itself is used verbatim (e.g., after SWR retry machinery).
            const isNotConfiguredError =
              parsedInfo?.notConfigured === true ||
              /notConfigured.*true/i.test(errorText) ||
              /is not configured/i.test(errorText)

            const isKnownTenantIssue =
              (status === 400 &&
                (/analytics api/i.test(errorText) ||
                 /unidentifiedrequestsource/i.test(errorText) ||
                 /consistencylevel/i.test(errorText) ||
                 /InvalidFilter/i.test(errorText) ||
                 /does not support.*filter/i.test(errorText))) ||
              /authorization_requestdenied/i.test(errorText) ||
              /insufficient privileges/i.test(errorText) ||
              /auditlog\.read\.all/i.test(errorText) ||
              /auditlogs\/signins/i.test(errorText) ||
              // DevOps is an optional integration; ADO API errors are expected when not licensed/configured
              /azure devops is not configured/i.test(errorText) ||
              /azure devops api error/i.test(errorText) ||
              /ado \w+ api error/i.test(errorText) ||
              // Power Platform API errors are expected when PP is unavailable or unlicensed in the tenant
              /power platform resource query/i.test(errorText) ||
              /power platform access denied/i.test(errorText)

            // Optional integrations: suppress all errors from these route prefixes in dev,
            // since pages handle the error states visually and the underlying causes vary
            // (missing config, MSAL token failures, AADSTS codes, upstream API errors, etc.)
            const optionalIntegrationPrefixes = [
              '/api/devops/',
              // SharePoint tenant admin endpoints require SharePoint/Global Administrator role
              // plus admin-consented SharePointTenantSettings.* permissions; the page UI shows a
              // friendly error card explaining the requirements.
              '/api/admin/sharepoint/',
            ]
            const isOptionalIntegrationError = optionalIntegrationPrefixes.some((prefix) =>
              keyAsString.startsWith(prefix)
            )

            if (!isAuthError && !isTransientError && !isNotConfiguredError && !isKnownTenantIssue && !isOptionalIntegrationError) {
              // Use console.warn (not console.error) so Next.js 16 Turbopack's dev overlay
              // does NOT elevate this into a red "Console Error" popup. These are recoverable
              // API errors that pages already surface with their own error UI — logging is
              // for developer debugging only.
              console.warn('SWR Error:', {
                key: keyAsString,
                status: status ?? 'unknown',
                error: errorInfo,
                fullError: error,
              })
            }
          }
        },
        
        // Log success in development
        onSuccess: (data, key) => {
          if (process.env.NODE_ENV === 'development' && process.env.DEBUG_SWR) {
            if (process.env.NODE_ENV === 'development') console.log('SWR Success:', { key, dataSize: JSON.stringify(data).length })
          }
        },
      }}
    >
      {children}
    </SWRConfig>
  )
}
