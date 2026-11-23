import type { DataverseAttribute, DataverseSolution, DataverseTable } from '../types/interfaces'

export const NODE_WIDTH = 280
export const HEADER_HEIGHT = 56
export const ROW_HEIGHT = 24
const BODY_PADDING = 8
const SELF_ROW_HEIGHT = 26
const RANK_GAP = 200
const NODE_GAP = 36
const SUBCOLUMN_GAP = 40
const MAX_COLUMN_HEIGHT = 1800
const COMPONENT_GAP = 120

/** Rendering a very large graph makes the canvas unusable, so the model is capped. */
export const MAX_GRAPH_TABLES = 150

export type ErdGraphDepth = 1 | 2 | 'all'

export interface ErdGraphOptions {
  focus: string
  depth: ErdGraphDepth
  includeAttributes: boolean
  includeRelationships: boolean
  /** Show tables that are referenced by relationships but are not part of the solution. */
  includeExternal: boolean
  /** Maximum columns shown on each table card (0 = all). */
  maxColumns: number
}

export interface ErdGraphColumn {
  logicalName: string
  displayName: string
  type: string
  isPrimaryId: boolean
  isPrimaryName: boolean
  isRequired: boolean
  isLookup: boolean
}

export interface ErdGraphNode {
  id: string
  label: string
  logicalName: string
  columns: ErdGraphColumn[]
  totalColumns: number
  hiddenColumns: number
  relationshipCount: number
  selfRelationships: number
  isFocus: boolean
  isIntersect: boolean
  /** True when the table is referenced by a relationship but is not in the solution. */
  isExternal: boolean
  x: number
  y: number
  width: number
  height: number
}

export type ErdEdgeKind = 'oneToMany' | 'manyToMany'

export interface ErdGraphEdge {
  id: string
  /** The "one" side for oneToMany, otherwise the first table alphabetically. */
  source: string
  /** The "many" side for oneToMany, otherwise the second table alphabetically. */
  target: string
  kind: ErdEdgeKind
  schemaName: string
  lookupColumn?: string
}

export interface ErdGraph {
  nodes: ErdGraphNode[]
  edges: ErdGraphEdge[]
  /** Tables in scope that were dropped to keep the graph renderable. */
  omittedTables: number
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
}

function isLookupAttribute(attribute: DataverseAttribute): boolean {
  return attribute.type === 'lookup' || (attribute.lookupTargets?.length ?? 0) > 0
}

/**
 * Orders columns so a capped card still shows the most informative ones:
 * primary key, primary name, lookups (relationship columns), required, then the rest.
 */
export function prioritizeAttributes(attributes: DataverseAttribute[]): DataverseAttribute[] {
  const rank = (attribute: DataverseAttribute): number => {
    if (attribute.isPrimaryId) return 0
    if (attribute.isPrimaryName) return 1
    if (isLookupAttribute(attribute)) return 2
    if (attribute.isRequired) return 3
    return 4
  }
  return [...attributes].sort((a, b) =>
    rank(a) - rank(b) || compareText(a.displayName || a.logicalName, b.displayName || b.logicalName))
}

export function estimateNodeHeight(visibleColumns: number, hasHiddenColumns: boolean, hasSelfRelationship = false): number {
  const rows = visibleColumns + (hasHiddenColumns ? 1 : 0)
  return HEADER_HEIGHT + rows * ROW_HEIGHT + (rows > 0 ? BODY_PADDING : 0) + (hasSelfRelationship ? SELF_ROW_HEIGHT : 0)
}

function neighborMap(tables: DataverseTable[], inScope: (name: string) => boolean): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>()
  const link = (a: string, b: string) => {
    if (!adjacency.has(a)) adjacency.set(a, new Set())
    adjacency.get(a)!.add(b)
  }
  for (const table of tables) {
    for (const relationship of table.relationships ?? []) {
      const related = relationship.relatedTable
      if (!related || related === table.logicalName || !inScope(related)) continue
      link(table.logicalName, related)
      link(related, table.logicalName)
    }
  }
  return adjacency
}

/**
 * Returns the in-solution tables within `depth` relationship hops of the focus table,
 * ordered by distance and then name. Tables beyond MAX_GRAPH_TABLES are counted as omitted.
 */
export function selectScopeTables(
  solution: DataverseSolution,
  focus: string,
  depth: ErdGraphDepth,
): { tables: DataverseTable[]; omitted: number } {
  const byName = new Map(solution.tables.map((table) => [table.logicalName, table] as const))
  const label = (name: string) => byName.get(name)?.displayName || name

  let ordered: string[]
  if (depth === 'all' || !byName.has(focus)) {
    ordered = [...byName.keys()].sort((a, b) => compareText(label(a), label(b)))
    if (byName.has(focus)) ordered = [focus, ...ordered.filter((name) => name !== focus)]
  } else {
    const adjacency = neighborMap(solution.tables, (name) => byName.has(name))
    const distance = new Map<string, number>([[focus, 0]])
    const queue = [focus]
    while (queue.length) {
      const current = queue.shift()!
      const currentDistance = distance.get(current)!
      if (currentDistance >= depth) continue
      const next = [...(adjacency.get(current) ?? [])].sort((a, b) => compareText(label(a), label(b)))
      for (const name of next) {
        if (distance.has(name)) continue
        distance.set(name, currentDistance + 1)
        queue.push(name)
      }
    }
    ordered = [...distance.keys()]
  }

  const kept = ordered.slice(0, MAX_GRAPH_TABLES)
  return {
    tables: kept.map((name) => byName.get(name)!),
    omitted: Math.max(0, ordered.length - kept.length),
  }
}

/** The solution restricted to the graph scope, for text exports. */
export function scopeSolution(
  solution: DataverseSolution,
  focus: string,
  depth: ErdGraphDepth,
  includeExternal: boolean,
): DataverseSolution {
  const { tables } = selectScopeTables(solution, focus, depth)
  const inScope = new Set(tables.map((table) => table.logicalName))
  return {
    ...solution,
    tables: tables.map((table) => ({
      ...table,
      relationships: includeExternal
        ? table.relationships
        : table.relationships.filter((relationship) => inScope.has(relationship.relatedTable)),
    })),
  }
}

interface RawEdge {
  source: string
  target: string
  kind: ErdEdgeKind
  schemaName: string
  lookupColumn?: string
}

/** Dataverse lists a relationship from both tables; normalize and de-duplicate it. */
function collectEdges(
  tables: DataverseTable[],
  nodeIds: Set<string>,
  includeExternal: boolean,
  selfCounts: Map<string, number>,
  externalNames: Set<string>,
): ErdGraphEdge[] {
  const edges = new Map<string, RawEdge>()

  for (const table of tables) {
    for (const relationship of table.relationships ?? []) {
      const related = relationship.relatedTable
      if (!related) continue
      if (related === table.logicalName) {
        selfCounts.set(table.logicalName, (selfCounts.get(table.logicalName) ?? 0) + 1)
        continue
      }
      if (!nodeIds.has(related)) {
        if (!includeExternal) continue
        externalNames.add(related)
      }

      let source = table.logicalName
      let target = related
      let kind: ErdEdgeKind = 'oneToMany'
      if (relationship.type === 'ManyToOne') {
        source = related
        target = table.logicalName
      } else if (relationship.type === 'ManyToMany') {
        kind = 'manyToMany'
        if (compareText(source, target) > 0) [source, target] = [target, source]
      }

      const key = `${kind}|${relationship.schemaName || `${source}>${target}`}`
      const existing = edges.get(key)
      if (existing) {
        existing.lookupColumn ??= relationship.lookupColumn
        continue
      }
      edges.set(key, {
        source,
        target,
        kind,
        schemaName: relationship.schemaName,
        lookupColumn: relationship.lookupColumn,
      })
    }
  }

  return [...edges.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([key, edge]) => ({ id: key, ...edge }))
}

export function buildErdGraph(solution: DataverseSolution, options: ErdGraphOptions): ErdGraph {
  const { tables, omitted } = selectScopeTables(solution, options.focus, options.depth)
  const scopeIds = new Set(tables.map((table) => table.logicalName))
  const selfCounts = new Map<string, number>()
  const externalNames = new Set<string>()

  const edges = options.includeRelationships
    ? collectEdges(tables, scopeIds, options.includeExternal, selfCounts, externalNames)
    : []

  const relationshipCounts = new Map<string, number>()
  for (const edge of edges) {
    relationshipCounts.set(edge.source, (relationshipCounts.get(edge.source) ?? 0) + 1)
    relationshipCounts.set(edge.target, (relationshipCounts.get(edge.target) ?? 0) + 1)
  }

  const nodes: ErdGraphNode[] = tables.map((table) => {
    const prioritized = options.includeAttributes ? prioritizeAttributes(table.attributes ?? []) : []
    const limit = options.maxColumns > 0 ? options.maxColumns : prioritized.length
    const visible = prioritized.slice(0, limit)
    const hiddenColumns = Math.max(0, prioritized.length - visible.length)
    return {
      id: table.logicalName,
      label: table.displayName || table.logicalName,
      logicalName: table.logicalName,
      columns: visible.map((attribute) => ({
        logicalName: attribute.logicalName,
        displayName: attribute.displayName || attribute.logicalName,
        type: attribute.type,
        isPrimaryId: attribute.isPrimaryId,
        isPrimaryName: attribute.isPrimaryName,
        isRequired: attribute.isRequired,
        isLookup: isLookupAttribute(attribute),
      })),
      totalColumns: table.attributes?.length ?? 0,
      hiddenColumns,
      relationshipCount: (relationshipCounts.get(table.logicalName) ?? 0) + (selfCounts.get(table.logicalName) ?? 0),
      selfRelationships: selfCounts.get(table.logicalName) ?? 0,
      isFocus: table.logicalName === options.focus,
      isIntersect: !!table.isIntersect,
      isExternal: false,
      x: 0,
      y: 0,
      width: NODE_WIDTH,
      height: estimateNodeHeight(visible.length, hiddenColumns > 0, (selfCounts.get(table.logicalName) ?? 0) > 0),
    }
  })

  for (const name of [...externalNames].sort(compareText)) {
    nodes.push({
      id: name,
      label: name,
      logicalName: name,
      columns: [],
      totalColumns: 0,
      hiddenColumns: 0,
      relationshipCount: relationshipCounts.get(name) ?? 0,
      selfRelationships: 0,
      isFocus: false,
      isIntersect: false,
      isExternal: true,
      x: 0,
      y: 0,
      width: NODE_WIDTH,
      height: estimateNodeHeight(0, false),
    })
  }

  layoutErdGraph(nodes, edges)
  return { nodes, edges, omittedTables: omitted }
}

function connectedComponents(nodes: ErdGraphNode[], edges: ErdGraphEdge[]): ErdGraphNode[][] {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue
    adjacency.set(edge.source, [...(adjacency.get(edge.source) ?? []), edge.target])
    adjacency.set(edge.target, [...(adjacency.get(edge.target) ?? []), edge.source])
  }
  const seen = new Set<string>()
  const components: ErdGraphNode[][] = []
  for (const node of nodes) {
    if (seen.has(node.id)) continue
    const component: ErdGraphNode[] = []
    const stack = [node.id]
    seen.add(node.id)
    while (stack.length) {
      const id = stack.pop()!
      component.push(byId.get(id)!)
      for (const next of adjacency.get(id) ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        stack.push(next)
      }
    }
    components.push(component.sort((a, b) => nodes.indexOf(a) - nodes.indexOf(b)))
  }
  return components
}

/** Assigns each node to a rank so parents ("one" side) sit left of children ("many" side). */
function assignRanks(component: ErdGraphNode[], edges: ErdGraphEdge[]): Map<string, number> {
  const ids = component.map((node) => node.id)
  const idSet = new Set(ids)
  const outgoing = new Map<string, string[]>(ids.map((id) => [id, []]))
  for (const edge of edges) {
    if (idSet.has(edge.source) && idSet.has(edge.target)) outgoing.get(edge.source)!.push(edge.target)
  }

  // Drop back edges found by DFS so cycles cannot break layering.
  const state = new Map<string, 'visiting' | 'done'>()
  const acyclic = new Map<string, string[]>(ids.map((id) => [id, []]))
  const visit = (id: string) => {
    state.set(id, 'visiting')
    for (const next of outgoing.get(id) ?? []) {
      const nextState = state.get(next)
      if (nextState === 'visiting') continue
      acyclic.get(id)!.push(next)
      if (!nextState) visit(next)
    }
    state.set(id, 'done')
  }
  for (const id of ids) if (!state.has(id)) visit(id)

  const incomingCount = new Map<string, number>(ids.map((id) => [id, 0]))
  for (const targets of acyclic.values()) for (const target of targets) incomingCount.set(target, incomingCount.get(target)! + 1)

  const rank = new Map<string, number>(ids.map((id) => [id, 0]))
  const queue = ids.filter((id) => incomingCount.get(id) === 0)
  const topological: string[] = []
  while (queue.length) {
    const id = queue.shift()!
    topological.push(id)
    for (const next of acyclic.get(id)!) {
      rank.set(next, Math.max(rank.get(next)!, rank.get(id)! + 1))
      incomingCount.set(next, incomingCount.get(next)! - 1)
      if (incomingCount.get(next) === 0) queue.push(next)
    }
  }

  // Pull source tables next to their closest child instead of leaving them at rank 0.
  for (const id of [...topological].reverse()) {
    const targets = acyclic.get(id)!
    if (targets.length === 0 || (rank.get(id) ?? 0) !== 0) continue
    const hasParent = ids.some((other) => acyclic.get(other)!.includes(id))
    if (!hasParent) rank.set(id, Math.min(...targets.map((target) => rank.get(target)!)) - 1)
  }
  const lowest = Math.min(...rank.values())
  if (lowest !== 0) for (const [id, value] of rank) rank.set(id, value - lowest)
  return rank
}

function orderRanks(layers: ErdGraphNode[][], edges: ErdGraphEdge[]): void {
  const neighbors = new Map<string, string[]>()
  for (const edge of edges) {
    neighbors.set(edge.source, [...(neighbors.get(edge.source) ?? []), edge.target])
    neighbors.set(edge.target, [...(neighbors.get(edge.target) ?? []), edge.source])
  }
  const rankOf = new Map<string, number>()
  layers.forEach((layer, index) => layer.forEach((node) => rankOf.set(node.id, index)))

  const sweep = (indexes: number[], direction: 'down' | 'up') => {
    for (const index of indexes) {
      const position = new Map<string, number>()
      layers.forEach((layer) => layer.forEach((node, i) => position.set(node.id, layer.length > 1 ? i / (layer.length - 1) : 0.5)))
      const score = (node: ErdGraphNode, previous: number): number => {
        const references = (neighbors.get(node.id) ?? []).filter((id) =>
          direction === 'down' ? (rankOf.get(id) ?? index) < index : (rankOf.get(id) ?? index) > index)
        if (references.length === 0) return previous
        return references.reduce((sum, id) => sum + (position.get(id) ?? 0), 0) / references.length
      }
      const previous = new Map(layers[index].map((node, i) => [node.id, i] as const))
      layers[index] = [...layers[index]].sort((a, b) => score(a, previous.get(a.id)!) - score(b, previous.get(b.id)!)
        || previous.get(a.id)! - previous.get(b.id)!)
    }
  }

  const all = layers.map((_, index) => index)
  for (let pass = 0; pass < 4; pass++) {
    sweep(all.slice(1), 'down')
    sweep([...all].reverse().slice(1), 'up')
  }
}

interface ComponentLayout {
  width: number
  height: number
  place: () => void
}

/** Left-to-right layered layout. Tall layers wrap into sub-columns to keep the canvas wide, not endless. */
function layoutComponent(component: ErdGraphNode[], edges: ErdGraphEdge[]): ComponentLayout {
  const rank = assignRanks(component, edges)
  const layers: ErdGraphNode[][] = []
  for (const node of component) {
    const index = rank.get(node.id) ?? 0
    while (layers.length <= index) layers.push([])
    layers[index].push(node)
  }
  const populated = layers.filter((layer) => layer.length > 0)
  orderRanks(populated, edges.filter((edge) => component.some((node) => node.id === edge.source)))

  const placements: { node: ErdGraphNode; x: number; y: number }[] = []
  let cursorX = 0
  let totalHeight = 0
  const layerBlocks: { subColumns: ErdGraphNode[][]; x: number }[] = []

  for (const layer of populated) {
    const subColumns: ErdGraphNode[][] = [[]]
    let columnHeight = 0
    for (const node of layer) {
      const next = columnHeight + node.height + (columnHeight > 0 ? NODE_GAP : 0)
      if (columnHeight > 0 && next > MAX_COLUMN_HEIGHT) {
        subColumns.push([])
        columnHeight = 0
      }
      columnHeight += node.height + (columnHeight > 0 ? NODE_GAP : 0)
      subColumns[subColumns.length - 1].push(node)
    }
    layerBlocks.push({ subColumns, x: cursorX })
    for (const column of subColumns) {
      const height = column.reduce((sum, node) => sum + node.height, 0) + NODE_GAP * Math.max(0, column.length - 1)
      totalHeight = Math.max(totalHeight, height)
    }
    cursorX += subColumns.length * NODE_WIDTH + (subColumns.length - 1) * SUBCOLUMN_GAP + RANK_GAP
  }

  for (const block of layerBlocks) {
    block.subColumns.forEach((column, columnIndex) => {
      const height = column.reduce((sum, node) => sum + node.height, 0) + NODE_GAP * Math.max(0, column.length - 1)
      let y = (totalHeight - height) / 2
      for (const node of column) {
        placements.push({ node, x: block.x + columnIndex * (NODE_WIDTH + SUBCOLUMN_GAP), y })
        y += node.height + NODE_GAP
      }
    })
  }

  return {
    width: Math.max(NODE_WIDTH, cursorX - RANK_GAP),
    height: totalHeight,
    place: () => placements.forEach(({ node, x, y }) => {
      node.x = Math.round(x)
      node.y = Math.round(y)
    }),
  }
}

/** Lays out disconnected groups separately, then packs them into rows. Mutates node positions. */
export function layoutErdGraph(nodes: ErdGraphNode[], edges: ErdGraphEdge[]): void {
  const layouts = connectedComponents(nodes, edges)
    .map((component) => ({ component, layout: layoutComponent(component, edges) }))
    .sort((a, b) => b.component.length - a.component.length)

  const area = layouts.reduce((sum, { layout }) => sum + layout.width * layout.height, 0)
  const rowLimit = Math.max(layouts[0]?.layout.width ?? 0, Math.sqrt(area) * 1.6)

  let x = 0
  let y = 0
  let rowHeight = 0
  for (const { component, layout } of layouts) {
    if (x > 0 && x + layout.width > rowLimit) {
      x = 0
      y += rowHeight + COMPONENT_GAP
      rowHeight = 0
    }
    layout.place()
    // place() wrote component-local coordinates; shift them into the packed position.
    for (const node of component) {
      node.x += x
      node.y += y
    }
    x += layout.width + COMPONENT_GAP
    rowHeight = Math.max(rowHeight, layout.height)
  }
}
