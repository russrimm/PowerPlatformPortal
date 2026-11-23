import { getResolvedAuthUrl, resolveEntraCredentials } from '@/lib/authConfig'
import HomeClient from './HomeClient'

export default function Home() {
  const credentials = resolveEntraCredentials()
  const missing = [
    !getResolvedAuthUrl() && 'AUTH_URL',
    !(process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET) && 'AUTH_SECRET',
    !credentials.tenantId && 'AZURE_TENANT_ID',
    !credentials.clientId && 'AZURE_CLIENT_ID',
    !credentials.clientSecret && 'AZURE_CLIENT_SECRET',
  ].filter(Boolean)
  const setupError = missing.length
    ? `Setup required: configure ${missing.join(', ')} in this portal's private runtime settings. See README.md. No live tenant connection is configured.`
    : undefined
  return <HomeClient setupError={setupError} />
}
