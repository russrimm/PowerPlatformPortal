import { SpanStatusCode, trace } from '@opentelemetry/api'
import type { Session } from 'next-auth'
import type { NextRequest } from 'next/server'

export interface PortalActivityEvent {
  action: string
  area: string
  outcome: 'success' | 'failure' | 'unauthorized' | 'validation_error'
  statusCode?: number
  resourceType?: string
  resourceId?: string
  details?: string
}

const tracer = trace.getTracer('portal-360-activity')

function getUserId(session?: Session | null): string {
  if (!session?.user) return 'anonymous'
  const user = session.user as Record<string, unknown>
  const candidate =
    (typeof user.id === 'string' && user.id) ||
    (typeof user.oid === 'string' && user.oid) ||
    (typeof user.email === 'string' && user.email) ||
    (typeof user.name === 'string' && user.name)
  return candidate || 'authenticated'
}

export function trackPortalActivity(
  request: NextRequest,
  event: PortalActivityEvent,
  session?: Session | null
): void {
  try {
    const span = tracer.startSpan(`portal.activity.${event.action}`)

    span.setAttribute('portal.activity.action', event.action)
    span.setAttribute('portal.activity.area', event.area)
    span.setAttribute('portal.activity.outcome', event.outcome)
    span.setAttribute('portal.activity.user_id', getUserId(session))
    span.setAttribute('http.method', request.method)
    span.setAttribute('http.route', request.nextUrl.pathname)

    if (event.statusCode !== undefined) {
      span.setAttribute('http.status_code', event.statusCode)
    }
    if (event.resourceType) {
      span.setAttribute('portal.activity.resource_type', event.resourceType)
    }
    if (event.resourceId) {
      span.setAttribute('portal.activity.resource_id', event.resourceId)
    }
    if (event.details) {
      span.setAttribute('portal.activity.details', event.details)
    }

    if (event.outcome === 'failure') {
      span.setStatus({ code: SpanStatusCode.ERROR, message: event.details || 'Activity failed' })
    } else {
      span.setStatus({ code: SpanStatusCode.OK })
    }

    span.end()
  } catch (error) {
    // Never block API behavior because of telemetry issues.
    console.warn('[ActivityTelemetry] Failed to record portal activity:', error)
  }
}
