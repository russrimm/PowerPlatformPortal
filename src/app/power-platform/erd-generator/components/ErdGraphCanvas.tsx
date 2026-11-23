'use client'

import { memo, useCallback, useEffect, useId, useMemo, useState } from 'react'
import {
  applyNodeChanges,
  BaseEdge,
  Background,
  BackgroundVariant,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { ErdGraph, ErdGraphEdge, ErdGraphNode } from './erdGraph'

interface TableNodeData extends Record<string, unknown> {
  table: ErdGraphNode
  inspected: boolean
  muted: boolean
}

interface RelationshipEdgeData extends Record<string, unknown> {
  relationship: ErdGraphEdge
  active: boolean
  muted: boolean
  markerPrefix: string
  /** Vertical shift that separates several relationships between the same two tables. */
  offsetY: number
}

type TableNode = Node<TableNodeData, 'table'>
type RelationshipEdge = Edge<RelationshipEdgeData, 'relationship'>

const EDGE_COLOR = 'var(--portal-chart-axis)'
const EDGE_ACTIVE_COLOR = 'var(--portal-chart-blue)'

function useIsDarkTheme(): boolean {
  const [dark, setDark] = useState(false)
  useEffect(() => {
    const root = document.documentElement
    const read = () => setDark(root.classList.contains('dark'))
    read()
    const observer = new MutationObserver(read)
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => observer.disconnect()
  }, [])
  return dark
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const read = () => setReduced(query.matches)
    read()
    query.addEventListener('change', read)
    return () => query.removeEventListener('change', read)
  }, [])
  return reduced
}

const hiddenHandle = { opacity: 0, pointerEvents: 'none' as const, width: 1, height: 1, minWidth: 1, minHeight: 1 }

const TableNodeView = memo(function TableNodeView({ data }: NodeProps<TableNode>) {
  const { table, inspected, muted } = data
  const headerTone = table.isFocus
    ? 'bg-(--portal-standard-action) text-white'
    : table.isExternal
      ? 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
      : table.isIntersect
        ? 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
        : 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
  const border = inspected
    ? 'border-(--portal-standard-info-text) ring-2 ring-blue-500/60'
    : table.isExternal
      ? 'border-dashed border-(--portal-standard-border)'
      : 'border-(--portal-standard-border)'

  return (
    <div
      className={`w-[280px] overflow-hidden rounded-lg border-2 bg-(--portal-standard-panel) text-(--portal-standard-text) shadow-sm ${border} ${muted ? 'opacity-70' : ''}`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} style={hiddenHandle} />
      <div className={`flex h-14 flex-col justify-center px-3 ${headerTone}`}>
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold" title={table.label}>{table.label}</span>
          {table.isFocus ? <span className="shrink-0 rounded bg-white/25 px-1.5 text-[10px] font-semibold uppercase">Focus</span> : null}
          {table.isIntersect ? <span className="shrink-0 rounded bg-black/10 px-1.5 text-[10px] font-semibold uppercase dark:bg-white/15">Link</span> : null}
          {table.isExternal ? <span className="shrink-0 rounded bg-black/10 px-1.5 text-[10px] font-semibold uppercase dark:bg-white/15">Outside</span> : null}
        </div>
        <div className="truncate font-mono text-[11px] opacity-80" title={table.logicalName}>{table.logicalName}</div>
      </div>
      {table.columns.length > 0 || table.hiddenColumns > 0 ? (
        <ul className="py-1">
          {table.columns.map((column) => (
            <li key={column.logicalName} className="flex h-6 items-center gap-2 px-3 text-xs" title={column.logicalName}>
              <span className="w-6 shrink-0 text-[10px] font-bold text-(--portal-standard-info-text)">
                {column.isPrimaryId ? <>PK<span className="sr-only"> primary key</span></> : column.isLookup ? <>FK<span className="sr-only"> lookup</span></> : null}
              </span>
              <span className={`truncate ${column.isPrimaryId || column.isPrimaryName ? 'font-semibold' : ''}`}>
                {column.displayName}
                {column.isRequired ? <><span aria-hidden="true" className="text-(--portal-standard-danger-text)"> *</span><span className="sr-only"> required</span></> : null}
              </span>
              <span className="ml-auto shrink-0 font-mono text-[10px] text-(--portal-standard-muted)">{column.type}</span>
            </li>
          ))}
          {table.hiddenColumns > 0 ? (
            <li className="flex h-6 items-center px-3 text-xs italic text-(--portal-standard-muted)">
              + {table.hiddenColumns} more {table.hiddenColumns === 1 ? 'column' : 'columns'}
            </li>
          ) : null}
        </ul>
      ) : null}
      {table.selfRelationships > 0 ? (
        <div className="border-t border-(--portal-standard-border) px-3 py-1 text-[11px] text-(--portal-standard-muted)">
          Self-referencing: {table.selfRelationships}
        </div>
      ) : null}
      <Handle type="source" position={Position.Right} isConnectable={false} style={hiddenHandle} />
    </div>
  )
})

const RelationshipEdgeView = memo(function RelationshipEdgeView({
  sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data,
}: EdgeProps<RelationshipEdge>) {
  if (!data) return null
  const { relationship, active, muted, markerPrefix, offsetY } = data
  const [path, labelX, labelY] = getBezierPath({
    sourceX, sourceY: sourceY + offsetY, targetX, targetY: targetY + offsetY, sourcePosition, targetPosition,
  })
  const many = `url(#${markerPrefix}-many${active ? '-active' : ''})`
  const one = `url(#${markerPrefix}-one${active ? '-active' : ''})`
  const cardinality = relationship.kind === 'manyToMany' ? 'N:N' : '1:N'

  return (
    <>
      <BaseEdge
        path={path}
        markerStart={relationship.kind === 'manyToMany' ? many : one}
        markerEnd={many}
        interactionWidth={0}
        style={{
          stroke: active ? EDGE_ACTIVE_COLOR : EDGE_COLOR,
          strokeWidth: active ? 2.5 : 1.5,
          opacity: muted ? 0.3 : 1,
        }}
      />
      <EdgeLabelRenderer>
        <div
          className={`pointer-events-none absolute rounded border bg-(--portal-standard-panel) px-1 text-[10px] leading-4 text-(--portal-standard-text) ${active ? 'border-(--portal-standard-info-text)' : 'border-(--portal-standard-border)'} ${muted ? 'opacity-40' : ''}`}
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
        >
          <span className="font-semibold">{cardinality}</span>
          <span className="sr-only"> {relationship.schemaName}</span>
        </div>
      </EdgeLabelRenderer>
    </>
  )
})

const nodeTypes = { table: TableNodeView }
const edgeTypes = { relationship: RelationshipEdgeView }

function MarkerDefs({ prefix }: { prefix: string }) {
  const markers = [
    { suffix: 'one', color: EDGE_COLOR, shape: <path d="M3 0V14M8 0V14" /> },
    { suffix: 'many', color: EDGE_COLOR, shape: <path d="M0 7H14M0 7L14 0M0 7L14 14" /> },
    { suffix: 'one-active', color: EDGE_ACTIVE_COLOR, shape: <path d="M3 0V14M8 0V14" /> },
    { suffix: 'many-active', color: EDGE_ACTIVE_COLOR, shape: <path d="M0 7H14M0 7L14 0M0 7L14 14" /> },
  ]
  return (
    <svg aria-hidden="true" focusable="false" width="0" height="0" className="absolute">
      <defs>
        {markers.map(({ suffix, color, shape }) => (
          <marker
            key={suffix}
            id={`${prefix}-${suffix}`}
            viewBox="0 0 14 14"
            refX="14"
            refY="7"
            markerWidth="14"
            markerHeight="14"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <g fill="none" strokeWidth="1.6" style={{ stroke: color }}>{shape}</g>
          </marker>
        ))}
      </defs>
    </svg>
  )
}

function toFlowNodes(graph: ErdGraph): TableNode[] {
  return graph.nodes.map((table) => ({
    id: table.id,
    type: 'table',
    position: { x: table.x, y: table.y },
    data: { table, inspected: false, muted: false },
    ariaLabel: `${table.label}, ${table.logicalName}${table.isExternal ? ', outside this solution' : ''}, ${table.totalColumns} columns, ${table.relationshipCount} relationships`,
    initialWidth: table.width,
    initialHeight: table.height,
  }))
}

export interface ErdGraphCanvasProps {
  graph: ErdGraph
  focusTable: string
  inspectedTable: string
  onInspectTable: (logicalName: string) => void
  onFocusTable: (logicalName: string) => void
  height?: string
}

function CanvasInner({ graph, focusTable, inspectedTable, onInspectTable, onFocusTable, height }: ErdGraphCanvasProps) {
  const markerPrefix = `erd-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const describedBy = `${markerPrefix}-help`
  const dark = useIsDarkTheme()
  const reducedMotion = usePrefersReducedMotion()
  const { fitView } = useReactFlow()
  const [nodes, setNodes] = useState<TableNode[]>(() => toFlowNodes(graph))

  const neighbors = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const edge of graph.edges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set())
      if (!map.has(edge.target)) map.set(edge.target, new Set())
      map.get(edge.source)!.add(edge.target)
      map.get(edge.target)!.add(edge.source)
    }
    return map
  }, [graph.edges])

  const fitOptions = useMemo(() => ({ padding: 0.15, maxZoom: 1, minZoom: 0.05, duration: reducedMotion ? 0 : 250 }), [reducedMotion])

  const centerOnFocus = useCallback(() => {
    const ids = [focusTable, ...(neighbors.get(focusTable) ?? [])].filter((id) => graph.nodes.some((node) => node.id === id))
    void fitView({ ...fitOptions, nodes: ids.length > 0 ? ids.map((id) => ({ id })) : undefined })
  }, [fitOptions, fitView, focusTable, graph.nodes, neighbors])

  const resetLayout = useCallback(() => {
    setNodes(toFlowNodes(graph))
    void fitView(fitOptions)
  }, [fitOptions, fitView, graph])

  const displayNodes = useMemo<TableNode[]>(() => {
    const related = neighbors.get(inspectedTable)
    return nodes.map((node) => ({
      ...node,
      selected: node.id === inspectedTable,
      data: {
        ...node.data,
        inspected: node.id === inspectedTable,
        muted: !!inspectedTable && !!related && node.id !== inspectedTable && !related.has(node.id),
      },
    }))
  }, [inspectedTable, neighbors, nodes])

  const edges = useMemo<RelationshipEdge[]>(() => {
    const groups = new Map<string, string[]>()
    for (const relationship of graph.edges) {
      const key = [relationship.source, relationship.target].sort().join('|')
      groups.set(key, [...(groups.get(key) ?? []), relationship.id])
    }
    return graph.edges.map((relationship) => {
      const active = relationship.source === inspectedTable || relationship.target === inspectedTable
      const siblings = groups.get([relationship.source, relationship.target].sort().join('|')) ?? []
      const offsetY = (siblings.indexOf(relationship.id) - (siblings.length - 1) / 2) * 22
      return {
        id: relationship.id,
        type: 'relationship',
        source: relationship.source,
        target: relationship.target,
        selectable: false,
        focusable: false,
        data: { relationship, active, muted: !!inspectedTable && !active, markerPrefix, offsetY },
      }
    })
  }, [graph.edges, inspectedTable, markerPrefix])

  const onNodesChange = useCallback((changes: NodeChange<TableNode>[]) => {
    const selection = changes.find((change) => change.type === 'select' && change.selected)
    if (selection && selection.type === 'select') onInspectTable(selection.id)
    // Selection is owned by the parent so the details panel and canvas stay in sync.
    setNodes((current) => applyNodeChanges(changes.filter((change) => change.type !== 'select'), current))
  }, [onInspectTable])

  return (
    <div
      role="region"
      aria-label="ERD interactive graph canvas"
      aria-describedby={describedBy}
      className="relative w-full overflow-hidden rounded border border-(--portal-standard-border) bg-(--portal-standard-panel)"
      style={{ height: height ?? 'clamp(480px, 70vh, 860px)' }}
    >
      <p id={describedBy} className="sr-only">
        Tab moves between tables. Enter selects a table to inspect it. Arrow keys move the selected table. Double-click a table to focus the graph on it.
        The same columns and relationships are listed in the details section below the canvas.
      </p>
      <MarkerDefs prefix={markerPrefix} />
      <ReactFlow
        nodes={displayNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeDoubleClick={(_, node) => { if (!node.data.table.isExternal) onFocusTable(node.id) }}
        onInit={() => { centerOnFocus() }}
        colorMode={dark ? 'dark' : 'light'}
        minZoom={0.05}
        maxZoom={2}
        zoomOnDoubleClick={false}
        nodesConnectable={false}
        edgesFocusable={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} />
        <Controls showInteractive={false} fitViewOptions={fitOptions} />
        <MiniMap
          pannable
          zoomable
          ariaLabel="ERD minimap"
          nodeColor={(node) => {
            const table = (node as TableNode).data.table
            return table.isFocus ? '#2563eb' : table.isExternal ? '#9ca3af' : '#64748b'
          }}
        />
        <Panel position="top-left" className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={centerOnFocus}
            className="h-8 rounded-md border border-(--portal-standard-border) bg-white px-3 text-xs font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 dark:bg-(--portal-standard-border)/60"
          >
            Center on focus
          </button>
          <button
            type="button"
            onClick={resetLayout}
            className="h-8 rounded-md border border-(--portal-standard-border) bg-white px-3 text-xs font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 dark:bg-(--portal-standard-border)/60"
          >
            Reset layout
          </button>
        </Panel>
        <Panel position="top-right" className="hidden rounded border border-(--portal-standard-border) bg-white/90 px-2 py-1 text-[11px] text-(--portal-standard-text) dark:bg-(--portal-standard-panel)/90 sm:block">
          Parent (one) → child (many, crow&apos;s foot). Dashed card: outside this solution. Relationship names are listed below.
        </Panel>
      </ReactFlow>
    </div>
  )
}

export default function ErdGraphCanvas(props: ErdGraphCanvasProps) {
  const graphKey = `${props.graph.nodes.map((node) => `${node.id}:${node.columns.length}:${node.x}:${node.y}`).join('|')}#${props.graph.edges.length}`
  return (
    <ReactFlowProvider>
      <CanvasInner key={graphKey} {...props} />
    </ReactFlowProvider>
  )
}
