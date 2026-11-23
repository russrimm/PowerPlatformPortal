import { NextResponse } from 'next/server'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { reauthRequiredResponse } from '@/lib/api-auth'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { classifyDataverseSolutionError } from '@/lib/power-platform/solution-metadata'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { SolutionImportRequestSchema } from '@/lib/schemas/solutionImport'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/import
 *
 * Imports a Power Platform solution asynchronously via ImportSolutionAsync.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - customizationFile: string (required) — base64-encoded solution zip
 * - overwriteUnmanagedCustomizations: boolean (default false)
 * - publishWorkflows: boolean (default true)
 * - convertToManaged: boolean (default false)
 * - skipProductUpdateDependencies: boolean (default false)
 * - holdingSolution: boolean (default false)
 *
 * Returns:
 * - asyncOperationId: ID to monitor the import job
 * - importJobId: ID for the import job record
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
  let targetId: string | undefined
  let importJobId: string | undefined
  try {
    const parsed = SolutionImportRequestSchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid solution import request', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const {
      instanceUrl,
      customizationFile,
      importJobId: parsedImportJobId,
      overwriteUnmanagedCustomizations = false,
      publishWorkflows = true,
      convertToManaged = false,
      skipProductUpdateDependencies = false,
      holdingSolution = false,
    } = parsed.data
    targetId = new URL(instanceUrl).hostname
    importJobId = parsedImportJobId

    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const importRes = await fetch(`${base}/api/data/v9.2/ImportSolutionAsync`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({
        CustomizationFile: customizationFile,
        ImportJobId: importJobId,
        OverwriteUnmanagedCustomizations: overwriteUnmanagedCustomizations,
        PublishWorkflows: publishWorkflows,
        ConvertToManaged: convertToManaged,
        SkipProductUpdateDependencies: skipProductUpdateDependencies,
        HoldingSolution: holdingSolution,
      }),
    })

    const text = await importRes.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      json = { raw: text }
    }

    if (!importRes.ok) {
      const failure = classifyDataverseSolutionError(json)
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.import',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'dataverse-environment',
        targetId,
        details: {
          resourceId: importJobId,
          upstreamStatus: importRes.status,
          action: 'ImportSolutionAsync',
        },
      })
      console.error('[Solution Import] Upstream request failed:', { status: importRes.status, kind: failure.kind, code: failure.code })
      return NextResponse.json(
        {
          error: 'Failed to initiate solution import',
          errorKind: failure.kind,
          errorCode: failure.code,
          connectionReferences: failure.connectionReferences,
          importJobId,
        },
        { status: importRes.status },
      )
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.import',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'dataverse-environment',
      targetId,
      details: {
        resourceId: importJobId,
        upstreamStatus: importRes.status,
        action: 'ImportSolutionAsync',
      },
    })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)

    return NextResponse.json({
      asyncOperationId: json.AsyncOperationId,
      importJobId,
      instanceUrl,
      message: 'Solution import initiated successfully',
      cacheFresh,
    })
  } catch (error: unknown) {
    if (isDelegatedAuthRequiredError(error)) {
      return reauthRequiredResponse(error.reason, error.requiredScopes)
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.import',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'dataverse-environment',
      targetId,
      details: {
        resourceId: importJobId,
        action: 'ImportSolutionAsync',
      },
    })
    console.error(
      '[Solution Import] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    return NextResponse.json({ error: 'Failed to initiate solution import' }, { status: 500 })
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to initiate solution import',
})
