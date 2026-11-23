import type { ReactNode } from 'react'
import type { CopilotStudioAgent } from '@/types/agentAnalytics'

const NOT_REPORTED = 'Not reported'

type InventoryAgent = Pick<
  CopilotStudioAgent,
  | 'harness'
  | 'harnessDerived'
  | 'authentication'
  | 'sharedWithViewersUserCount'
  | 'sharedWithViewersGroupCount'
  | 'sharedWithViewersEntireTenant'
  | 'sharedWithEditorsUserCount'
  | 'sharedWithEditorsGroupCount'
  | 'distinctConnectors'
  | 'distinctConnectorOps'
  | 'isWebSearchEnabledForKnowledge'
  | 'lastUsed'
  | 'createdById'
  | 'createdByDisplayName'
  | 'orchestration'
  | 'createdIn'
  | 'entraAgentBlueprintId'
  | 'inventorySchemaName'
  | 'inventoryLastPublishedAt'
>

interface Props {
  agent: InventoryAgent
  /**
   * `detail` lists inventory fields that the agent page does not already show.
   * `panel` adds orchestration, authoring tool, blueprint, schema, and
   * publication fields for surfaces without their own property grid.
   */
  scope?: 'detail' | 'panel'
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

export function formatSharingSummary(
  users: number | null | undefined,
  groups: number | null | undefined,
  entireTenant?: boolean | null,
): string {
  const parts: string[] = []
  if (entireTenant === true) parts.push('Entire tenant')
  if (entireTenant === false) parts.push('Not tenant-wide')
  if (typeof users === 'number') parts.push(plural(users, 'user'))
  if (typeof groups === 'number') parts.push(plural(groups, 'group'))
  return parts.length > 0 ? parts.join(', ') : NOT_REPORTED
}

function formatCount(value: number | null | undefined): string {
  return typeof value === 'number' ? value.toLocaleString('en-US') : NOT_REPORTED
}

function formatFlag(value: boolean | null | undefined, onLabel: string, offLabel: string): string {
  if (value === true) return onLabel
  if (value === false) return offLabel
  return NOT_REPORTED
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return NOT_REPORTED
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function Field({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">{label}</dt>
      <dd className={`text-sm text-slate-700 dark:text-slate-300 break-words ${mono ? 'font-mono text-xs' : ''}`}>
        {children}
      </dd>
    </div>
  )
}

/**
 * Copilot Studio agent inventory fields (microsoft.copilotstudio/agents).
 * Absent values render as "Not reported" rather than false or zero.
 * https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-agent-inventory
 */
export default function AgentInventoryDetails({ agent, scope = 'detail' }: Props) {
  const creator = agent.createdByDisplayName ?? agent.createdById ?? null

  return (
    <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
      <Field label="Harness">
        {agent.harness ? (
          <>
            {agent.harness}
            {agent.harnessDerived && (
              <span className="ml-1 text-xs text-slate-500 dark:text-slate-400">
                (derived)
                <span className="sr-only">
                  {' '}from agent generation, model, and authoring tool because the inventory did not report a harness
                </span>
              </span>
            )}
          </>
        ) : NOT_REPORTED}
      </Field>
      <Field label="Inventory authentication">{agent.authentication || NOT_REPORTED}</Field>
      {scope === 'panel' && (
        <>
          <Field label="Orchestration">{agent.orchestration || NOT_REPORTED}</Field>
          <Field label="Created in">{agent.createdIn || NOT_REPORTED}</Field>
        </>
      )}
      <Field label="Shared with viewers">
        {formatSharingSummary(
          agent.sharedWithViewersUserCount,
          agent.sharedWithViewersGroupCount,
          agent.sharedWithViewersEntireTenant,
        )}
        {agent.sharedWithViewersEntireTenant === true && (
          <span className="block text-xs text-slate-500 dark:text-slate-400">
            Entire-tenant sharing is reported even when an admin hasn&apos;t approved it.
          </span>
        )}
      </Field>
      <Field label="Shared with editors">
        {formatSharingSummary(agent.sharedWithEditorsUserCount, agent.sharedWithEditorsGroupCount)}
      </Field>
      <Field label="Power Platform connectors">{formatCount(agent.distinctConnectors)}</Field>
      <Field label="Connector operations">{formatCount(agent.distinctConnectorOps)}</Field>
      <Field label="Web search knowledge">
        {formatFlag(agent.isWebSearchEnabledForKnowledge, 'Enabled', 'Disabled')}
      </Field>
      <Field label="Last used">{formatDateTime(agent.lastUsed)}</Field>
      <Field label="Created by" mono={!agent.createdByDisplayName && !!creator}>
        {creator ?? NOT_REPORTED}
      </Field>
      {scope === 'panel' && (
        <>
          <Field label="Last published">{formatDateTime(agent.inventoryLastPublishedAt)}</Field>
          <Field label="Schema name" mono={!!agent.inventorySchemaName}>
            {agent.inventorySchemaName || NOT_REPORTED}
          </Field>
          <Field label="Agent blueprint ID" mono={!!agent.entraAgentBlueprintId}>
            {agent.entraAgentBlueprintId || NOT_REPORTED}
          </Field>
        </>
      )}
    </dl>
  )
}
