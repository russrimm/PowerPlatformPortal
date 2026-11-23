/**
 * Client-credentials (app-only) token for the Power Platform API.
 *
 * The only sanctioned caller is the scheduled pay-as-you-go guardrail sweep in
 * /api/power-platform/licensing/payg-guardrails/evaluate, which runs with no
 * signed-in user (docs/APP-ONLY-JOBS.md, category 3). User-triggered routes
 * must use the delegated getPowerPlatformTokenForUser() / getBapTokenForUser()
 * helpers in graphClient.ts instead.
 */

const TRANSIENT_NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

function isTransientNetworkError(err: unknown): boolean {
  let cur: any = err
  for (let i = 0; i < 5 && cur; i += 1) {
    if (typeof cur.code === 'string' && TRANSIENT_NETWORK_CODES.has(cur.code)) return true
    if (typeof cur.errno === 'string' && TRANSIENT_NETWORK_CODES.has(cur.errno)) return true
    cur = cur.cause
  }
  return false
}

async function tokenFetchWithRetry(url: string, init: RequestInit, label: string): Promise<Response> {
  const delaysMs = [300, 800, 1600]
  let lastErr: unknown
  for (let attempt = 0; attempt <= delaysMs.length; attempt += 1) {
    try {
      const res = await fetch(url, init)
      if (res.status >= 500 && res.status < 600 && attempt < delaysMs.length) {
        // Transient upstream error from Entra ID — retry.
        await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]))
        continue
      }
      return res
    } catch (err) {
      lastErr = err
      if (attempt < delaysMs.length && isTransientNetworkError(err)) {
        console.warn(`[${label}] transient network error (attempt ${attempt + 1}); retrying`)
        await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]))
        continue
      }
      throw err
    }
  }
  throw lastErr
}

/**
 * Get access token for Power Platform API (api.powerplatform.com) using client credentials.
 * Only for the scheduled PAYG guardrail sweep; see the module comment.
 */
export async function getPowerPlatformClientCredentialsToken(): Promise<string> {
  const tokenRes = await tokenFetchWithRetry(
    `https://login.microsoftonline.com/${process.env.AZURE_TENANT_ID}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.AZURE_CLIENT_ID!,
        client_secret: process.env.AZURE_CLIENT_SECRET!,
        scope: 'https://api.powerplatform.com/.default',
        grant_type: 'client_credentials',
      }),
    },
    'Power Platform token'
  );

  if (!tokenRes.ok) {
    const errorText = await tokenRes.text();
    throw new Error(`Failed to get Power Platform token: ${errorText}`);
  }

  const { access_token } = await tokenRes.json();
  return access_token;
}
