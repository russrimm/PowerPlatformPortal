type DataverseRequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  token: string
  body?: unknown
  headers?: Record<string, string>
  retries?: number
}

type DataverseRequestResult<T> = {
  ok: boolean
  status: number
  data?: T
  error?: {
    message: string
    hint?: string
    raw?: unknown
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function shouldRetry(status: number): boolean {
  return status === 429 || status >= 500
}

function getRetryAfterMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get('retry-after')
  const parsed = retryAfter ? Number.parseInt(retryAfter, 10) : NaN
  if (!Number.isNaN(parsed) && parsed > 0) {
    return parsed * 1000
  }
  return Math.min(1000 * Math.pow(2, attempt), 8000)
}

function mapDataverseHint(status: number): string | undefined {
  if (status === 400) return 'Validate Dataverse OData query/body syntax and schema.'
  if (status === 401) return 'Verify delegated token and Dataverse app user access.'
  if (status === 403) return 'Verify Dataverse security role permissions for this operation.'
  if (status === 404) return 'Verify entity set, route path, and record identifiers.'
  if (status === 412) return 'ETag precondition failed. Refresh and retry with current etag.'
  return undefined
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    return response.json().catch(() => null)
  }
  return response.text().catch(() => null)
}

function isRetriableNetworkError(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string } })?.cause
  const code = cause?.code
  if (typeof code !== 'string') return false
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  )
}

function describeNetworkError(err: unknown): { message: string; hint?: string } {
  const cause = (err as { cause?: { code?: string; hostname?: string } })?.cause
  const code = cause?.code
  const hostname = cause?.hostname
  if (code === 'ENOTFOUND') {
    return {
      message: `Dataverse host not found${hostname ? ` (${hostname})` : ''}.`,
      hint: 'Confirm the environment instanceUrl is correct and the Dataverse Web API host is reachable.',
    }
  }
  if (code === 'ECONNREFUSED') {
    return { message: 'Connection to Dataverse refused.', hint: 'Check firewall, proxy, or VPN settings.' }
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return { message: 'Dataverse request timed out.', hint: 'Retry shortly; the upstream service may be slow.' }
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') {
    return { message: 'Dataverse connection was reset.', hint: 'Transient network issue; retry the request.' }
  }
  const message = err instanceof Error ? err.message : 'Network error contacting Dataverse'
  return { message }
}

export async function dataverseRequest<T = unknown>(
  url: string,
  options: DataverseRequestOptions
): Promise<DataverseRequestResult<T>> {
  const retries = Math.max(0, options.retries ?? 2)

  let lastNetworkError: unknown
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let response: Response
    try {
      response = await fetch(url, {
        method: options.method || 'GET',
        headers: {
          Authorization: `Bearer ${options.token}`,
          'OData-Version': '4.0',
          'OData-MaxVersion': '4.0',
          Accept: 'application/json',
          ...options.headers,
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      })
    } catch (err) {
      lastNetworkError = err
      if (attempt < retries && isRetriableNetworkError(err)) {
        await sleep(Math.min(1000 * Math.pow(2, attempt), 8000))
        continue
      }
      const described = describeNetworkError(err)
      return {
        ok: false,
        status: 0,
        error: { message: described.message, hint: described.hint },
      }
    }

    const payload = await parseResponseBody(response)
    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        data: payload as T,
      }
    }

    if (attempt < retries && shouldRetry(response.status)) {
      await sleep(getRetryAfterMs(response, attempt))
      continue
    }

    const message =
      typeof payload === 'object' && payload && 'error' in (payload as Record<string, unknown>)
        ? String(((payload as { error?: { message?: string } }).error?.message || 'Dataverse request failed'))
        : `Dataverse request failed with HTTP ${response.status}`

    return {
      ok: false,
      status: response.status,
      error: {
        message,
        hint: mapDataverseHint(response.status),
        raw: payload,
      },
    }
  }

  return {
    ok: false,
    status: 0,
    error: {
      message:
        lastNetworkError instanceof Error
          ? `Dataverse request exhausted retries: ${lastNetworkError.message}`
          : 'Dataverse request exhausted retry attempts',
    },
  }
}

// `dataverseRequestAllPages` used to live here: an unbounded `while (nextUrl)`
// walk with no page cap. It had no callers, so it was deleted rather than
// bounded. Use `walkODataPages` in `@/lib/dataversePagination` for Dataverse
// paging; `graphPagination.ts` is Graph-specific because it retries through
// `fetchGraphWithRetry`. Do not reintroduce an uncapped loop.
