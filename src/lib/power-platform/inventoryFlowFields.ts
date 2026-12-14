// Flow fields in Resource Query whose wire shape differs from the Learn inventory schema.
//
// Learn documents `properties.trigger` as a connector string and `properties.triggerOperation` as an
// operation string. The live service (verified read-only against a tenant, Nov 2026) returns
// `properties.trigger` as an object `{ connectorId, operationId, connectorDisplayName?, operationDisplayName? }`,
// never returns `properties.triggerOperation`, adds `properties.flowTriggerType` (Instant, Automated,
// Scheduled), and reports activation as `properties.status` (Activated or Deactivated) rather than `state`.
// These expressions accept both shapes so a report keeps working if the service returns the documented form.
// https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema#cloud-flows

export type FlowFieldExtend = {
  $type: 'extend'
  FieldName: string
  Expression: string
}

const TRIGGER_IS_OBJECT = "gettype(properties.trigger) == 'dictionary'"

/** KQL for the connector that starts a flow; empty for built-in triggers such as manual, recurrence, or HTTP. */
export const FLOW_TRIGGER_CONNECTOR_EXPRESSION =
  `iff(${TRIGGER_IS_OBJECT}, tostring(properties.trigger.connectorId), tostring(properties.trigger))`

/** KQL for the operation that starts a flow. */
export const FLOW_TRIGGER_OPERATION_EXPRESSION =
  `iff(${TRIGGER_IS_OBJECT}, tostring(properties.trigger.operationId), tostring(properties.triggerOperation))`

/** KQL for the flow kind reported by the service: Instant, Automated, or Scheduled. */
export const FLOW_TRIGGER_KIND_EXPRESSION = 'tostring(properties.flowTriggerType)'

/** KQL for the flow activation status, tolerating the older `state` name. */
export const FLOW_STATUS_EXPRESSION = 'coalesce(tostring(properties.status), tostring(properties.state))'

/** Extend clauses that expose the trigger connector, operation, and kind as flat string columns. */
export const FLOW_TRIGGER_EXTEND_CLAUSES: readonly FlowFieldExtend[] = Object.freeze([
  { $type: 'extend', FieldName: 'triggerConnector', Expression: FLOW_TRIGGER_CONNECTOR_EXPRESSION },
  { $type: 'extend', FieldName: 'triggerOperationId', Expression: FLOW_TRIGGER_OPERATION_EXPRESSION },
  { $type: 'extend', FieldName: 'triggerKind', Expression: FLOW_TRIGGER_KIND_EXPRESSION },
  { $type: 'extend', FieldName: 'flowStatus', Expression: FLOW_STATUS_EXPRESSION },
])

/**
 * Project entries for the flow reports. `trigger` is the connector ID, empty for a built-in trigger such
 * as manual, recurrence, or HTTP; `triggerOperation` is the operation ID; `triggerType` is the flow kind.
 */
export const FLOW_TRIGGER_PROJECTIONS: readonly string[] = Object.freeze([
  'trigger = triggerConnector',
  'triggerOperation = triggerOperationId',
  'triggerType = triggerKind',
])

export interface FlowTriggerInfo {
  /** Trigger connector ID such as `shared_sharepointonline`; empty for a built-in trigger. */
  connectorId: string
  operationId: string
  /** Instant, Automated, or Scheduled when the service reports it. */
  kind: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Reads the trigger from an inventory row's `properties`, accepting the live object and the documented string form. */
export function readFlowTrigger(properties: unknown): FlowTriggerInfo {
  const bag = properties && typeof properties === 'object' ? properties as Record<string, unknown> : {}
  const trigger = bag.trigger
  if (trigger && typeof trigger === 'object' && !Array.isArray(trigger)) {
    const object = trigger as Record<string, unknown>
    return { connectorId: text(object.connectorId), operationId: text(object.operationId), kind: text(bag.flowTriggerType) }
  }
  return { connectorId: text(trigger), operationId: text(bag.triggerOperation), kind: text(bag.flowTriggerType) }
}
