import 'server-only'

import { getAccountTenantId } from '@/lib/accountTenant'
import { getServerTokens } from '@/lib/getServerToken'
import {
  getAzureTokenForUser, getBapTokenForUser, getGraphDelegatedToken, getLogAnalyticsTokenForUser,
  getPowerPlatformTokenForUser,
} from '@/lib/graphClient'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { getPowerAutomateDelegatedToken, getPvaDelegatedToken } from '@/lib/ppToken'
import { getStorageHealth } from '@/lib/storageHealth/service'
import { RESOURCES, type ResourceId } from './catalog'
import type { SetupVerificationDeps } from './probes'
import { createReadOnlyHttp } from './readOnlyHttp'

/**
 * Wires Setup verification to the portal's own delegated-token helpers.
 *
 * Every token is the signed-in user's, acquired by the helper the matching
 * feature already uses. There is no app-only path and no fallback to another
 * tenant: the sign-in probe closes the gate for a selected tenant that is not
 * the signed-in organization before any of these run.
 */
export function createServerDeps(input: { selectedTenantId: string }): SetupVerificationDeps {
  const sessionTokens = async () => {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    return { accessToken, idToken, refreshToken }
  }

  return {
    now: () => Date.now(),
    env: process.env,
    http: createReadOnlyHttp(),
    // An explicit refresh is honored by the service only when the last result is old enough, so this cannot hammer a backend.
    storageHealth: () => getStorageHealth({ refresh: true }),
    async identity() {
      const accountTenantId = await getAccountTenantId()
      const { accessToken, idToken, refreshToken } = await sessionTokens()
      return {
        accountTenantBound: accountTenantId !== null,
        accountTenantId,
        selectedTenantId: input.selectedTenantId,
        tokens: { access: Boolean(accessToken), id: Boolean(idToken), refresh: Boolean(refreshToken) },
      }
    },
    async acquireToken(resource: ResourceId, options) {
      switch (resource) {
        case 'graph': {
          const { accessToken, idToken, refreshToken } = await sessionTokens()
          return getGraphDelegatedToken({
            userAccessToken: accessToken ?? undefined,
            userIdToken: idToken ?? undefined,
            refreshToken: refreshToken ?? undefined,
          })
        }
        case 'powerAppsService':
          return getBapTokenForUser()
        case 'powerPlatformApi':
          return getPowerPlatformTokenForUser()
        case 'flowService':
          return getPowerAutomateDelegatedToken(await sessionTokens().then(t => ({
            userAccessToken: t.accessToken, userIdToken: t.idToken, refreshToken: t.refreshToken,
          })))
        case 'pva':
          return getPvaDelegatedToken(await sessionTokens().then(t => ({
            userAccessToken: t.accessToken, userIdToken: t.idToken, refreshToken: t.refreshToken,
          })))
        case 'dataverse':
          if (!options?.instanceUrl) throw new Error('A Dataverse environment is required.')
          return getUserDataverseToken(options.instanceUrl)
        case 'arm':
          return getAzureTokenForUser()
        case 'logAnalytics':
          return getLogAnalyticsTokenForUser()
        case 'purview':
          // The generic helper accepts any delegated scope, which keeps this working on a branch
          // without the dedicated Purview helper. Only the token audit label differs.
          return getAzureTokenForUser([RESOURCES.purview.audience])
        case 'cognitiveServices':
          throw new Error('No setup check uses the inference audience.')
      }
    },
  }
}
