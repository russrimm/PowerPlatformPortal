'use client'

import { useState } from 'react'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import type { BotComponent, ConnectionRefMap } from '../types/botTypes'
import { translateComponentType, parseYAMLForAdaptiveCards, parseGptMetadata, extractConnectionRefLogicalNames } from '../utils/botParsers'
import AdaptiveCardRenderer from './AdaptiveCardRenderer'

interface BotComponentsListProps {
  botId: string
  components: BotComponent[]
  connectionRefMap: ConnectionRefMap
  connectionRefLoading: boolean
}

export default function BotComponentsList({
  botId,
  components,
  connectionRefMap,
  connectionRefLoading,
}: BotComponentsListProps) {
  const [selectedComponentType, setSelectedComponentType] = useState<number | 'all'>('all')

  if (!components || components.length === 0) {
    return (
      <div className="text-sm text-(--portal-standard-muted) p-3 bg-(--portal-standard-surface) rounded border border-(--portal-standard-border)">
        <div className="font-medium mb-2">No components found for this bot</div>
        <div className="text-xs space-y-1">
          <div>This could mean:</div>
          <ul className="list-disc list-inside ml-2">
            <li>The bot has no components defined</li>
            <li>Components are not accessible with current permissions</li>
            <li>The botcomponents query returned no matching records</li>
          </ul>
          <div className="mt-2 font-mono bg-(--portal-standard-panel) p-2 rounded text-xs">
            Bot ID: {botId}
          </div>
        </div>
      </div>
    )
  }

  const typeCounts: Record<number, number> = {}
  components.forEach((comp) => {
    const type = comp.componenttype
    if (type !== undefined) typeCounts[type] = (typeCounts[type] || 0) + 1
  })

  const filteredComponents = components.filter(
    (comp) => selectedComponentType === 'all' || comp.componenttype === selectedComponentType,
  )

  return (
    <div>
      {Object.keys(typeCounts).length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          <button
            onClick={() => setSelectedComponentType('all')}
            className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
              selectedComponentType === 'all'
                ? 'bg-(--portal-standard-action) text-white'
                : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
            }`}
          >
            All ({components.length})
          </button>
          {Object.entries(typeCounts)
            .sort(([a], [b]) => Number(a) - Number(b))
            .map(([type, count]) => {
              const typeNum = Number(type)
              const typeName = translateComponentType(typeNum)
              return (
                <button
                  key={type}
                  onClick={() => setSelectedComponentType(typeNum)}
                  className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                    selectedComponentType === typeNum
                      ? 'bg-(--portal-standard-action) text-white'
                      : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                  }`}
                >
                  {typeName} ({count})
                </button>
              )
            })}
        </div>
      )}

      {filteredComponents.length === 0 ? (
        <div className="text-sm text-(--portal-standard-muted) p-3 bg-(--portal-standard-surface) rounded border border-(--portal-standard-border)">
          No components found for the selected type.
        </div>
      ) : (
        <div className="space-y-3">
          {filteredComponents.map((comp, idx) => (
            <ComponentCard
              key={comp.botcomponentid || idx}
              component={comp}
              connectionRefMap={connectionRefMap}
              connectionRefLoading={connectionRefLoading}
            />
          ))}
        </div>
      )}
    </div>
  )
}

interface ComponentCardProps {
  component: BotComponent
  connectionRefMap: ConnectionRefMap
  connectionRefLoading: boolean
}

function ComponentCard({ component: comp, connectionRefMap, connectionRefLoading }: ComponentCardProps) {
  const content = comp.data || comp.content

  return (
    <div className="bg-(--portal-standard-panel) rounded border border-(--portal-standard-border) p-3">
      <div className="flex items-start justify-between mb-2">
        <div className="flex-1">
          <div className="font-medium text-(--portal-standard-text)">
            {comp.name || 'Unnamed Component'}
          </div>
          {comp.componenttype !== undefined && (
            <div className="text-xs text-(--portal-standard-muted) mt-1">
              Type:{' '}
              {translateComponentType(
                comp.componenttype,
                comp['componenttype@OData.Community.Display.V1.FormattedValue'],
              )}
            </div>
          )}
          {comp.category && (
            <div className="text-xs text-(--portal-standard-muted)">
              Category: {comp.category}
            </div>
          )}
          {comp.language && (
            <div className="text-xs text-(--portal-standard-muted)">
              Language: {comp.language}
            </div>
          )}
          {comp.description && (
            <div className="text-xs text-(--portal-standard-muted) mt-1 italic">
              {comp.description.length > 150
                ? `${comp.description.substring(0, 150)}...`
                : comp.description}
            </div>
          )}
        </div>
        {comp.botcomponentid && (
          <div className="font-mono text-xs text-(--portal-standard-muted) ml-2">
            {comp.botcomponentid.substring(0, 8)}...
          </div>
        )}
      </div>

      {content && (
        <ComponentContent
          content={content}
          compContent={comp.content}
          compData={comp.data}
          connectionRefMap={connectionRefMap}
          connectionRefLoading={connectionRefLoading}
        />
      )}
    </div>
  )
}

interface ComponentContentProps {
  content: string
  compContent?: string
  compData?: string
  connectionRefMap: ConnectionRefMap
  connectionRefLoading: boolean
}

interface ConnectionRefRow {
  logicalName: string
  connectorId?: string | null
  displayName?: string | null
}

function buildConnectionRefColumns(connectionRefLoading: boolean): DataTableColumn<ConnectionRefRow>[] {
  return [
    { key: 'logicalName', header: 'Logical Name', rowHeader: true, className: 'font-mono wrap-anywhere', cell: (row) => row.logicalName },
    {
      key: 'connectorId',
      header: 'Connector ID',
      className: 'font-mono wrap-anywhere',
      exportValue: (row) => row.connectorId ?? '',
      cell: (row) => connectionRefLoading && !row.connectorId ? (
        <span className="opacity-50">loading…</span>
      ) : row.connectorId ? (
        row.connectorId
      ) : (
        <span className="opacity-40">—</span>
      ),
    },
    {
      key: 'displayName',
      header: 'Display Name',
      exportValue: (row) => row.displayName ?? '',
      cell: (row) => row.displayName ?? <span className="opacity-40">—</span>,
    },
  ]
}

function ComponentContent({
  content,
  compContent,
  compData,
  connectionRefMap,
  connectionRefLoading,
}: ComponentContentProps) {
  const adaptiveCards = parseYAMLForAdaptiveCards(content)
  const gptMetadata = parseGptMetadata(content)
  const connRefLogicalNames = extractConnectionRefLogicalNames(compContent, compData)

  return (
    <>
      {connRefLogicalNames.length > 0 && (
        <div className="mt-2 rounded border border-portal-accent-violet-border bg-portal-accent-violet-bg/70 px-3 py-2 text-xs text-portal-accent-violet-fg">
          <div className="font-semibold mb-1">Connection References</div>
          <DataTable<ConnectionRefRow>
            caption="Connection references"
            columns={buildConnectionRefColumns(connectionRefLoading)}
            rows={connRefLogicalNames.map(({ logicalName, apiName }) => {
              const ref = connectionRefMap[logicalName]
              return {
                logicalName,
                connectorId: ref?.connectorid ?? apiName,
                displayName: ref?.displayname,
              }
            })}
            getRowKey={(row) => row.logicalName}
          />
        </div>
      )}

      {gptMetadata && (
        <div className="mt-2 rounded border border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-bg)/70 px-3 py-2 text-xs text-(--portal-standard-info-text)">
          Metadata found (`kind: GptComponentMetadata`) and shown in the top summary section.
        </div>
      )}

      {adaptiveCards.length > 0 && (
        <div className="mt-3">
          <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 012.828 0l2.829 2.829a2 2 0 010 2.828l-8.486 8.485M7 17h.01"
              />
            </svg>
            Adaptive Card Preview{adaptiveCards.length > 1 ? ` (${adaptiveCards.length})` : ''}
          </div>
          <div className="space-y-3">
            {adaptiveCards.map((card, cardIdx) => (
              <div key={cardIdx}>
                <AdaptiveCardRenderer cardPayload={card} />
              </div>
            ))}
          </div>
        </div>
      )}

      <details className="mt-2">
        <summary className="cursor-pointer text-sm font-medium text-(--portal-standard-info-text) hover:underline">
          View Raw Definition {adaptiveCards.length > 0 ? '(YAML/JSON)' : ''}
        </summary>
        <pre className="mt-2 p-3 bg-(--portal-standard-surface) rounded text-xs overflow-x-auto overflow-y-auto border border-(--portal-standard-border) max-h-96">
          <code className="text-(--portal-standard-text)">
            {(() => {
              try {
                return JSON.stringify(JSON.parse(content), null, 2)
              } catch {
                return content
              }
            })()}
          </code>
        </pre>
      </details>
    </>
  )
}
