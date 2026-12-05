import { NextRequest, NextResponse } from 'next/server'
import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { authorizeTenant } from '@/lib/dal/authorized-tenant'
import { readSolutionCatalog } from '@/lib/power-platform/solution-analysis/catalog.server'
import { NO_STORE, failureResponse } from '@/lib/power-platform/solution-analysis/route-support.server'
import { AnalysisCatalogQuerySchema } from '@/lib/schemas/solutionAnalysis'
import { resolveTenantSolutionEnvironment } from '@/lib/tenants/solutions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * `GET /api/power-platform/solutions/analyze/catalog?tenantId=&environmentId=`
 *
 * Read-only list of the solutions in one environment, for the analysis picker.
 * The organization URL comes from fresh environment discovery for the selected
 * tenant, never from the browser. A tenant that cannot use delegated Dataverse
 * access fails explicitly; the home tenant is never substituted.
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const params = request.nextUrl.searchParams
  const parsed = AnalysisCatalogQuerySchema.safeParse(Object.fromEntries(params))
  if (!parsed.success || [...params.keys()].some((key) => params.getAll(key).length !== 1)) {
    return NextResponse.json({ error: 'Invalid solution catalog query.' }, { status: 400, headers: NO_STORE })
  }

  try {
    await authorizeTenant('portal.read', parsed.data.tenantId)
    const { origin, token } = await resolveTenantSolutionEnvironment(parsed.data)
    const catalog = await readSolutionCatalog({ origin, token, signal: request.signal })
    return NextResponse.json({
      tenantId: parsed.data.tenantId,
      environmentId: parsed.data.environmentId,
      ...catalog,
      checkedAt: new Date().toISOString(),
    }, { headers: NO_STORE })
  } catch (error) {
    return failureResponse(error, 'Unable to read the solutions in the selected environment.', 'Solution analysis catalog')
  }
}
