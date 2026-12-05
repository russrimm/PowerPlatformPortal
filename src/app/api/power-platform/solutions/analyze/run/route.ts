import { NextRequest, NextResponse } from 'next/server'
import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { authorizeTenant } from '@/lib/dal/authorized-tenant'
import { readBoundedJson } from '@/lib/http/boundedJson'
import { runSolutionAnalysis } from '@/lib/power-platform/solution-analysis/pipeline.server'
import {
  NO_STORE,
  acquireInflight,
  describeFailure,
  failureResponse,
} from '@/lib/power-platform/solution-analysis/route-support.server'
import { AnalysisRunRequestSchema, type AnalysisStreamEvent } from '@/lib/schemas/solutionAnalysis'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 600

/** Stops 30 seconds before the platform limit so the stream can still close cleanly. */
const RUN_BUDGET_MS = 570_000

/**
 * `POST /api/power-platform/solutions/analyze/run`
 *
 * Body: `{ tenantId, environmentId, solutionId, includePackage }`.
 * Response: newline-delimited JSON events (`stage`, then `result` or `error`),
 * so the page can show progress and cancel by aborting the request.
 *
 * Strictly read-only. Order of checks: session, CSRF, portal permission,
 * request validation, tenant authorization, one run at a time per user and
 * tenant. Nothing contacts Microsoft before all of them pass.
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let body: unknown
  try {
    body = await readBoundedJson(request, 4_096, {
      status: 400,
      createError: (_reason, status) => Object.assign(new Error('Invalid solution analysis request.'), { status }),
    })
  } catch {
    return NextResponse.json({ error: 'Invalid solution analysis request.' }, { status: 400, headers: NO_STORE })
  }
  const parsed = AnalysisRunRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid solution analysis request.' }, { status: 400, headers: NO_STORE })
  }

  let userId: string
  let tenantId: string
  try {
    const context = await authorizeTenant('portal.read', parsed.data.tenantId)
    userId = context.userId
    tenantId = context.tenantId
  } catch (error) {
    return failureResponse(error, 'Unable to analyze the solution.', 'Solution analysis')
  }

  const release = acquireInflight(`${userId.toLowerCase()}|${tenantId.toLowerCase()}`)
  if (!release) {
    return NextResponse.json(
      { error: 'An analysis is already running for you in this tenant. Wait for it to finish, or cancel it first.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': '30' } },
    )
  }

  const controller = new AbortController()
  const abort = () => controller.abort()
  request.signal.addEventListener('abort', abort, { once: true })
  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    async start(streamController) {
      const send = (event: AnalysisStreamEvent) => {
        try {
          streamController.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
        } catch {
          // The client went away; the run is already being aborted.
        }
      }
      try {
        const result = await runSolutionAnalysis({
          ...parsed.data,
          signal: controller.signal,
          deadline: Date.now() + RUN_BUDGET_MS,
          onStage: (stage, detail) => send({ type: 'stage', stage, detail }),
        })
        send({ type: 'result', result })
      } catch (error) {
        if (!controller.signal.aborted) {
          const failure = await describeFailure(error, 'The solution analysis failed.', 'Solution analysis')
          send({ type: 'error', status: failure.status, body: failure.body })
        }
      } finally {
        request.signal.removeEventListener('abort', abort)
        release()
        try {
          streamController.close()
        } catch {
          // Already closed by a cancel.
        }
      }
    },
    cancel() {
      controller.abort()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
