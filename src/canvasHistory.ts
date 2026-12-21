import type { CanvasPoint, CanvasProject, ImageSize } from './projects'

export type CanvasGraph = Pick<CanvasProject, 'imageNodes' | 'mediaNodes' | 'connections'>
export type CanvasHistoryDirection = 'undo' | 'redo'
export type CanvasHistory = Record<CanvasHistoryDirection, CanvasGraph[]>
export type CanvasNodePositions = ReadonlyMap<string, CanvasPoint>

export function canvasGraph({ imageNodes, mediaNodes, connections }: CanvasProject): CanvasGraph {
  return { imageNodes, mediaNodes, connections }
}

function positionNodes<Node extends CanvasPoint & { id: string }>(nodes: Node[] | undefined, positions: CanvasNodePositions) {
  let changed = false
  const updated = nodes?.map((node) => {
    const position = positions.get(node.id)
    if (!position || (position.x === node.x && position.y === node.y)) return node
    changed = true
    return { ...node, ...position }
  })
  return changed ? updated : nodes
}

export function repositionCanvasNodes<Graph extends CanvasGraph>(graph: Graph, positions: CanvasNodePositions): Graph {
  const imageNodes = positionNodes(graph.imageNodes, positions)
  const mediaNodes = positionNodes(graph.mediaNodes, positions)
  return imageNodes === graph.imageNodes && mediaNodes === graph.mediaNodes
    ? graph : { ...graph, imageNodes, mediaNodes }
}

function restoreNodeGeometry<Node extends CanvasPoint & { id: string; size?: ImageSize; pendingTask?: unknown }>(nodes?: Node[], saved?: Node[]) {
  const current = new Map(nodes?.map((node) => [node.id, node]))
  return saved?.map((node) => {
    // Keep the latest draft and results on cards that stay on the canvas.
    // Never resurrect a cancelled background task when undoing a card deletion.
    const next = current.get(node.id)
    if (!next) return node.pendingTask ? { ...node, pendingTask: undefined } : node
    const positioned = next.x === node.x && next.y === node.y ? next : { ...next, x: node.x, y: node.y }
    return next.size === node.size ? positioned : { ...positioned, size: node.size }
  })
}

export function restoreCanvasGraph(project: CanvasProject, graph: CanvasGraph): CanvasProject {
  return {
    ...project,
    connections: graph.connections,
    imageNodes: restoreNodeGeometry(project.imageNodes, graph.imageNodes),
    mediaNodes: restoreNodeGeometry(project.mediaNodes, graph.mediaNodes),
  }
}
