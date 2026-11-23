import { format } from 'date-fns'
import type { Flow } from './types'

export interface FlowTriggerInfo {
  key: string
  name: string
  type: string
  kind?: string
  inputs?: Record<string, unknown>
  schema?: unknown
  hasSchema?: boolean
}

export interface FlowActionInfo {
  key: string
  name: string
  type: string
  inputs?: Record<string, unknown>
  variableName?: string
  variableType?: string
  variableValue?: unknown
  typeWithValue?: string
}

export interface HttpEndpointInfo { actionKey: string; method: string; uri: string }

function getDefinition(flow: Flow): Record<string, unknown> | undefined {
  let definition = flow.properties?.definition || (flow as Record<string, unknown>).definition
  if (!definition && (flow as Record<string, unknown>).clientdata) {
    try {
      const clientdata = (flow as Record<string, unknown>).clientdata
      const clientData = typeof clientdata === 'string' ? JSON.parse(clientdata) : clientdata
      const clientProps = (clientData as Record<string, unknown>)?.properties as Record<string, unknown> | undefined
      definition = clientProps?.definition as Record<string, unknown> | undefined
    } catch {
      return undefined
    }
  }
  return definition && typeof definition === 'object' ? definition as Record<string, unknown> : undefined
}

export function parseFlowTriggers(flow: Flow): FlowTriggerInfo[] {
  const definition = getDefinition(flow)
  const triggers = definition?.triggers as Record<string, unknown> | undefined
  if (!triggers) return []

  return Object.entries(triggers).map(([triggerKey, triggerData]) => {
    const td = triggerData as Record<string, unknown>
    const metadata = td.metadata as Record<string, unknown> | undefined
    const inputs = td.inputs as Record<string, unknown> | undefined
    const trigger: FlowTriggerInfo = {
      key: triggerKey,
      name: (metadata?.operationMetadataId as string) || triggerKey,
      type: td.type as string,
      kind: td.kind as string | undefined,
      inputs,
    }
    if (td.type === 'Request' || td.kind === 'Http' || td.kind === 'Button') {
      trigger.schema = inputs?.schema
      trigger.hasSchema = !!inputs?.schema
    }
    return trigger
  })
}

export function parseFlowActions(flow: Flow): FlowActionInfo[] {
  const definition = getDefinition(flow)
  const actions = definition?.actions as Record<string, unknown> | undefined
  if (!actions) return []

  return Object.entries(actions).map(([actionKey, actionData]) => {
    const ad = actionData as Record<string, unknown>
    const metadata = ad.metadata as Record<string, unknown> | undefined
    const inputs = ad.inputs as Record<string, unknown> | undefined
    const action: FlowActionInfo = {
      key: actionKey,
      name: (metadata?.operationMetadataId as string) || actionKey,
      type: ad.type as string,
      inputs,
    }
    if (ad.type === 'InitializeVariable' || ad.type === 'initializevariable') {
      const variables = inputs?.variables as Array<Record<string, unknown>> | undefined
      const variableValue = variables?.[0]?.value
      const valueDisplay = variableValue !== undefined && variableValue !== null ? ` = ${JSON.stringify(variableValue)}` : variableValue === null ? ' = null' : ' = (empty)'
      action.variableName = (variables?.[0]?.name as string) || 'Unknown'
      action.variableType = (variables?.[0]?.type as string) || 'Unknown'
      action.variableValue = variableValue
      action.typeWithValue = `${action.variableType}${valueDisplay}`
    }
    return action
  })
}

function collectHttpEndpoints(actions: Record<string, unknown>, results: HttpEndpointInfo[]) {
  Object.entries(actions).forEach(([key, actionData]) => {
    const ad = actionData as Record<string, unknown>
    const type = (ad.type as string | undefined)?.toLowerCase()
    if (type === 'http') {
      const inputs = ad.inputs as Record<string, unknown> | undefined
      const uri = inputs?.uri as string | undefined
      const method = (inputs?.method as string | undefined) || 'GET'
      if (uri) results.push({ actionKey: key, method: method.toUpperCase(), uri })
    }
    const nested: Record<string, unknown>[] = []
    if (ad.actions && typeof ad.actions === 'object') nested.push(ad.actions as Record<string, unknown>)
    if (ad.else && typeof (ad.else as Record<string, unknown>)?.actions === 'object') nested.push((ad.else as Record<string, unknown>).actions as Record<string, unknown>)
    if (ad.cases && typeof ad.cases === 'object') {
      Object.values(ad.cases as Record<string, unknown>).forEach(value => {
        const caseActions = (value as Record<string, unknown>)?.actions
        if (caseActions && typeof caseActions === 'object') nested.push(caseActions as Record<string, unknown>)
      })
    }
    nested.forEach(item => collectHttpEndpoints(item, results))
  })
}

export function extractHttpEndpoints(flow: Flow): HttpEndpointInfo[] {
  const actions = getDefinition(flow)?.actions as Record<string, unknown> | undefined
  if (!actions) return []
  const results: HttpEndpointInfo[] = []
  collectHttpEndpoints(actions, results)
  return results
}

export function formatDisplayDate(value: unknown): string {
  if (!value || (typeof value !== 'string' && typeof value !== 'number')) return 'N/A'
  try { return format(new Date(value), 'PPp') } catch { return 'N/A' }
}

export function getFlowGuid(flow: unknown): string {
  const record = flow as { workflowId?: unknown; name?: unknown; id?: unknown } | null | undefined
  return String(record?.workflowId || record?.name || record?.id || '')
}

export function getFlowDisplayName(flow: unknown): string {
  const record = flow as { name?: unknown; properties?: { displayName?: unknown } } | null | undefined
  return String(record?.properties?.displayName || record?.name || 'Unnamed Flow')
}
