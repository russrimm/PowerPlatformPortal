import { cache10min, isRefreshRequest, keyForRefresh, scopeCacheKey } from '@/lib/cache'
import { dataverseReadFailureResponse } from '@/lib/dataverseReadResponse'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import {
  buildDataverseUrl,
  dataverseGetAllPages,
} from '@/lib/power-platform/dataverseRead.server'
import {
  combineEnvironmentVariables,
  ENV_VAR_DEFINITION_SELECT,
  ENV_VAR_NOT_SECRET_FILTER,
  ENV_VAR_SECRET_FILTER,
  ENV_VAR_VALUE_NOT_SECRET_FILTER,
  ENV_VAR_VALUE_SELECT,
} from '@/lib/power-platform/environmentVariables'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { normalizeDataverseUrl } from '@/lib/validators'

// Power Platform Environment Variables API
// GET /api/power-platform/environment-variables?instanceUrl=https://orgXXXX.crm.dynamics.com
//
// Secret variables are listed by name and type only. Their default and current
// values point into Azure Key Vault, so their definitions are read without the
// default value and no value row of a secret variable is requested.

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const FORBIDDEN_MESSAGE =
  'You do not have permission to read environment variables in this environment. ' +
  'Ask an environment administrator to assign you a security role that can read them, such as System Customizer.'

export const GET = withRouteTemplate(async ({ request, session }) => {
  const { searchParams } = new URL(request.url)
  const instanceUrl = searchParams.get('instanceUrl')
  // `noCache` is the older spelling of `refresh`.
  const refresh = isRefreshRequest(request) || searchParams.get('noCache') === 'true'

  if (!instanceUrl) {
    return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
  }
  const normalized = normalizeDataverseUrl(instanceUrl)
  if (!normalized) {
    return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
  }
  const origin = normalized.toLowerCase()

  try {
    const cacheKey = await keyForRefresh(
      scopeCacheKey('pp-env-vars', session, { instanceUrl: origin }),
      refresh,
    )

    const load = async () => {
      const token = await getUserDataverseToken(origin)
      const definitionsUrl = (filter: string, select: string) =>
        buildDataverseUrl(origin, 'environmentvariabledefinitions', {
          $select: select,
          $filter: filter,
          $orderby: 'displayname asc',
        })

      const [plain, secrets] = await Promise.all([
        dataverseGetAllPages(
          definitionsUrl(ENV_VAR_NOT_SECRET_FILTER, `${ENV_VAR_DEFINITION_SELECT},defaultvalue`),
          token,
        ),
        dataverseGetAllPages(definitionsUrl(ENV_VAR_SECRET_FILTER, ENV_VAR_DEFINITION_SELECT), token),
      ])

      // Values of secret variables are never requested. A failure here degrades the list instead of failing it.
      const values = await dataverseGetAllPages(
        buildDataverseUrl(origin, 'environmentvariablevalues', {
          $select: ENV_VAR_VALUE_SELECT,
          $filter: ENV_VAR_VALUE_NOT_SECRET_FILTER,
        }),
        token,
        { formattedValues: false },
      ).catch((error: unknown) => {
        console.error('Failed to fetch environment variable values:', error instanceof Error ? error.name : 'error')
        return null
      })

      const definitionRows = [...plain.rows, ...secrets.rows]
      const combined = combineEnvironmentVariables(definitionRows, values?.rows ?? [])
      return {
        value: combined,
        count: combined.length,
        definitionsCount: definitionRows.length,
        valuesCount: values?.rows.length ?? 0,
        // False when a read stopped at the page cap or the values could not be read.
        complete: !plain.truncated && !secrets.truncated && values !== null && !values.truncated,
        // When true, a definition without a value means "unknown", not "not set".
        valuesUnavailable: values === null,
      }
    }

    // A rejection is never cached, so only a successful read is stored.
    const data = await cache10min(cacheKey, load, ['power-platform', 'dataverse', 'environment-variables'])
    return Response.json(data, {
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Cache': refresh ? 'BYPASS' : 'CACHEABLE',
      },
    })
  } catch (error) {
    return dataverseReadFailureResponse(error, {
      logPrefix: 'environment-variables',
      forbiddenMessage: FORBIDDEN_MESSAGE,
    })
  }
})
