import 'server-only'

import {
  DefaultAzureCredential,
  ManagedIdentityCredential,
  type DefaultAzureCredentialOptions,
  type TokenCredential,
} from '@azure/identity'

/** Cosmos uses the host identity, not the Graph application's environment credential. */
export function buildCosmosCredential(
  env: NodeJS.ProcessEnv = process.env,
  options?: DefaultAzureCredentialOptions,
): TokenCredential {
  if (!env.IDENTITY_ENDPOINT && !env.MSI_ENDPOINT) return new DefaultAzureCredential(options)
  return env.COSMOS_DB_MANAGED_IDENTITY_CLIENT_ID
    ? new ManagedIdentityCredential({ ...options, clientId: env.COSMOS_DB_MANAGED_IDENTITY_CLIENT_ID })
    : new ManagedIdentityCredential(options)
}
