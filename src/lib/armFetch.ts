/**
 * armFetch — a thin fetch wrapper for Azure Resource Manager (ARM) and other
 * Azure REST API calls made directly via `fetch` (not via an @azure/* SDK client).
 *
 * Adds the required telemetry headers per the Azure Core telemetry policy:
 *   https://azure.github.io/azure-sdk/general_azurecore.html#telemetry-policy
 *
 * User-Agent format:
 *   <applicationId>/<version> (NODE-VERSION <node>; <os>)
 *
 * Usage (replace bare `fetch` in ARM route handlers):
 *   import { armFetch } from '@/lib/armFetch'
 *   const res = await armFetch(url, { headers: { Authorization: `Bearer ${token}` } })
 */
import os from 'os'

const APPLICATION_ID = 'PowerPlatformPortal'
const APP_VERSION = process.env.npm_package_version ?? '0.1.0'

/** User-Agent string that satisfies the Azure Core telemetry policy. */
export const ARM_USER_AGENT =
  `${APPLICATION_ID}/${APP_VERSION} (NODE-VERSION ${process.version}; ${os.type()} ${os.release()})`
    .slice(0, 256) // sanity cap

/**
 * Drop-in replacement for `fetch` when calling Azure REST APIs directly.
 * Merges the required User-Agent and Content-Type headers with any caller-supplied headers.
 */
export async function armFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const callerHeaders = new Headers(init.headers as HeadersInit | undefined)

  // User-Agent — identifies the portal application in ARM logs and App Insights
  if (!callerHeaders.has('User-Agent')) {
    callerHeaders.set('User-Agent', ARM_USER_AGENT)
  }

  // X-MS-UserAgent — fallback for platforms that strip User-Agent (per spec)
  if (!callerHeaders.has('X-MS-UserAgent')) {
    callerHeaders.set('X-MS-UserAgent', ARM_USER_AGENT)
  }

  // Default Content-Type for JSON payloads
  if (!callerHeaders.has('Content-Type')) {
    callerHeaders.set('Content-Type', 'application/json')
  }

  return fetch(url, { ...init, headers: callerHeaders })
}
