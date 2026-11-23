import { ConfidentialClientApplication } from '@azure/msal-node'
import { acquireTokenByRefreshTokenCached } from '@/lib/delegatedTokenCache'
import { getDelegatedCca } from '@/lib/delegatedCca'

let cca: ConfidentialClientApplication | null = null

function getCca(): ConfidentialClientApplication {
  if (!cca) {
    const CLIENT_ID = process.env.AZURE_CLIENT_ID
    const CLIENT_SECRET = process.env.AZURE_CLIENT_SECRET
    const TENANT_ID = process.env.AZURE_TENANT_ID

    if (!CLIENT_ID || !CLIENT_SECRET || !TENANT_ID) {
      throw new Error('Missing required environment variables: AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, or AZURE_TENANT_ID')
    }

    cca = new ConfidentialClientApplication({
      auth: {
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        authority: `https://login.microsoftonline.com/${TENANT_ID}`,
      },
      system: { loggerOptions: { piiLoggingEnabled: false } },
    })
  }
  return cca
}

function isTokenExpired(token: string): boolean {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return true
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString())
    if (!payload.exp) return true
    const expiresAt = payload.exp * 1000
    const bufferMs = 5 * 60 * 1000
    return expiresAt - Date.now() < bufferMs
  } catch {
    return true
  }
}

export async function acquireTokenByRefreshToken(refreshToken: string, scopes: string[]): Promise<string> {
  if (!refreshToken) throw new Error('Missing refresh token')
  const app = await getDelegatedCca()
  const result = await acquireTokenByRefreshTokenCached(app, { refreshToken, scopes })
  if (!result?.accessToken) throw new Error('Failed to acquire token with refresh token')
  return result.accessToken
}

interface DelegatedTokenOptions {
  userAccessToken?: string | null
  refreshToken?: string | null
}

export async function getAzureManagementToken({ userAccessToken, refreshToken }: DelegatedTokenOptions): Promise<string> {
  await getDelegatedCca()
  const scopes = ['https://management.azure.com/.default']

  if (userAccessToken && !isTokenExpired(userAccessToken)) {
    try {
      const parts = userAccessToken.split('.')
      if (parts.length === 3) {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString())
        if (
          payload.aud &&
          (payload.aud === 'https://management.azure.com' ||
            payload.aud === 'https://management.azure.com/' ||
            payload.aud === 'https://management.core.windows.net/')
        ) {
          return userAccessToken
        }
      }
    } catch {
      // fall through to refresh
    }
  }

  if (refreshToken) {
    try {
      return await acquireTokenByRefreshToken(refreshToken, scopes)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[Azure Token] Failed to refresh token:', msg)
      throw new Error('Failed to acquire Azure Management token')
    }
  }

  throw new Error('No valid token or refresh token available')
}

export async function getAzureResourceGraphToken(options: DelegatedTokenOptions): Promise<string> {
  return getAzureManagementToken(options)
}

export async function getAzureServicePrincipalToken(): Promise<string> {
  const clientId = process.env.AZURE_CLIENT_ID || process.env.AUTH_AZURE_AD_CLIENT_ID
  const clientSecret = process.env.AZURE_CLIENT_SECRET || process.env.AUTH_AZURE_AD_CLIENT_SECRET
  const tenantId = process.env.AZURE_TENANT_ID || process.env.AUTH_AZURE_AD_TENANT_ID

  if (!clientId || !clientSecret || !tenantId) {
    throw new Error('Service principal credentials not configured (AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, AZURE_TENANT_ID)')
  }

  const result = await getCca().acquireTokenByClientCredential({
    scopes: ['https://management.azure.com/.default'],
  })

  if (!result?.accessToken) throw new Error('Failed to acquire service principal token')
  return result.accessToken
}
