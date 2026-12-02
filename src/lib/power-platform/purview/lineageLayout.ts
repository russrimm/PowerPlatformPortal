import type { LineageEdge, LineageNode } from './types'

/**
 * Arranges lineage nodes into columns around the chosen asset: upstream
 * sources to the left (negative distance), the asset at 0, downstream targets
 * to the right. Pure and bounded, so it can be tested without a browser.
 */

export interface LineageLayer {
  /** Negative = upstream, 0 = the chosen asset, positive = downstream, null = related but not on a path. */
  distance: number | null
  nodes: LineageNode[]
}

function walk(start: string, adjacency: Map<string, string[]>, limit: number): Map<string, number> {
  const distances = new Map<string, number>([[start, 0]])
  const queue = [start]
  for (let index = 0; index < queue.length && distances.size <= limit; index += 1) {
    const current = queue[index]
    const depth = distances.get(current) ?? 0
    for (const next of adjacency.get(current) ?? []) {
      if (distances.has(next)) continue
      distances.set(next, depth + 1)
      queue.push(next)
    }
  }
  return distances
}

export function layoutLineage(nodes: LineageNode[], edges: LineageEdge[], baseGuid: string, limit = 500): LineageLayer[] {
  const forward = new Map<string, string[]>()
  const backward = new Map<string, string[]>()
  for (const edge of edges) {
    forward.set(edge.from, [...(forward.get(edge.from) ?? []), edge.to])
    backward.set(edge.to, [...(backward.get(edge.to) ?? []), edge.from])
  }
  const downstream = walk(baseGuid, forward, limit)
  const upstream = walk(baseGuid, backward, limit)

  const placement = new Map<string, number | null>()
  for (const node of nodes) {
    if (node.guid === baseGuid) placement.set(node.guid, 0)
    else {
      const down = downstream.get(node.guid)
      const up = upstream.get(node.guid)
      if (down !== undefined && (up === undefined || down <= up)) placement.set(node.guid, down)
      else if (up !== undefined) placement.set(node.guid, -up)
      else placement.set(node.guid, null)
    }
  }

  const layers = new Map<number | null, LineageNode[]>()
  for (const node of nodes) {
    const distance = placement.get(node.guid) ?? null
    layers.set(distance, [...(layers.get(distance) ?? []), node])
  }
  return [...layers.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a - b))
    .map(([distance, members]) => ({ distance, nodes: members }))
}
