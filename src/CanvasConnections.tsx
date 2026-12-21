import { memo, useId, useLayoutEffect, useRef } from 'react'
import { wireInWindow } from './canvasWindow'
import type { CanvasBounds } from './CanvasMarquee'
import { artwork } from './artwork'
import type { CanvasConnection, CanvasPoint, ImageSize } from './projects'
import type { CustomStyle } from './ui'
import type { ImageGenerationStatus } from './imageGeneration'
import { imageCardBodyOffsetY } from './imageCardGeometry'
import generationSpark from './assets/image-card/generation-spark.svg'

export const imageCardPortInset = 18
export const imageCardPortIconSize = 10
export const portCenterFromEdge = imageCardPortInset - imageCardPortIconSize / 2

export type CanvasPort = 'input' | 'output'
type ConnectionCard = CanvasPoint & ImageSize & { id: string }

export function CanvasCardPorts({ input = true, portStyle }: {
  input?: boolean
  portStyle: (port: CanvasPort) => CustomStyle | undefined
}) {
  return (['input', 'output'] as const).map((port) => {
    if (port === 'input' && !input) return null
    return <div className="canvas-image-port-hotspot" data-port-hotspot={port} key={port}>
      <div className="canvas-image-port-anchor">
        <button type="button" tabIndex={-1} className="canvas-image-port" data-canvas-port={port}
          aria-label={port === 'input' ? '连接上游' : '连接下游'} style={portStyle(port)}>
          <img src={artwork.cardPort} alt="" draggable={false} />
        </button>
      </div>
    </div>
  })
}

export interface ConnectionStart {
  nodeId: string
  port: CanvasPort
}

export type ConnectionOrigin = ConnectionStart | { nodeId?: undefined; port: 'output'; sourceIds: string[] }

export type AddNodeConnection = { origin: ConnectionOrigin; onConnected: (nodeId: string) => void }

export type ConnectionPreview = ConnectionOrigin & {
  targetId?: string
  point: CanvasPoint
}

export function connectionEdges(start: ConnectionOrigin, otherId: string): CanvasConnection[] {
  if ('sourceIds' in start) return start.sourceIds.map((sourceId) => ({ sourceId, targetId: otherId }))
  return start.port === 'output'
    ? [{ sourceId: start.nodeId, targetId: otherId }]
    : [{ sourceId: otherId, targetId: start.nodeId }]
}

function anchor(node: ConnectionCard, port: CanvasPort): CanvasPoint {
  return {
    x: node.x + (port === 'output' ? 1 : -1) * (node.width / 2 - 1),
    y: node.y + imageCardBodyOffsetY,
  }
}

function connectionPath(from: CanvasPoint, to: CanvasPoint) {
  if (to.x >= from.x) {
    if (from.y === to.y) return `M ${from.x} ${from.y} H ${to.x}`
    const bend = (to.x - from.x) / 2
    return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`
  }

  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  const reach = Math.min(176, distance * .44, Math.sqrt(-dx) * 7.5)
  const nearLevel = Math.max(0, 1 - Math.abs(dy) / 48)
  const lift = Math.min(28, distance * .14) * nearLevel ** 2
  const middleX = (from.x + to.x) / 2
  const middleY = (from.y + to.y) / 2 - lift
  const shoulderX = (dx + reach) / 4
  const shoulderY = dy / 4

  // Split a cubic at its midpoint. Lifting the middle and both adjacent handles
  // keeps the curve smooth while giving nearly level ports space to turn.
  return [
    `M ${from.x} ${from.y}`,
    `C ${from.x + reach / 2} ${from.y}, ${from.x + shoulderX} ${from.y + shoulderY - lift}, ${middleX} ${middleY}`,
    `C ${to.x - shoulderX} ${to.y - shoulderY - lift}, ${to.x - reach / 2} ${to.y}, ${to.x} ${to.y}`,
  ].join(' ')
}

function previewPath(start: CanvasPoint, preview: ConnectionPreview, nodes: Map<string, ConnectionCard>) {
  const other = !('sourceIds' in preview) && preview.targetId && nodes.get(preview.targetId)
  if (other) {
    const end = anchor(other, preview.port === 'output' ? 'input' : 'output')
    return preview.port === 'output' ? connectionPath(start, end) : connectionPath(end, start)
  }

  const end = preview.point
  const sign = preview.port === 'output' ? 1 : -1
  if (start.y === end.y && (end.x - start.x) * sign >= 0) return `M ${start.x} ${start.y} H ${end.x}`
  const pull = Math.min(80, Math.hypot(end.x - start.x, end.y - start.y) * .45) * sign
  return `M ${start.x} ${start.y} C ${start.x + pull} ${start.y}, ${end.x - pull / 2} ${end.y}, ${end.x} ${end.y}`
}

// Successively shorter strokes build a fade along the arc, including on tight turns.
const tailLayerCount = 40
function tailBrightness(position: number) {
  return position <= .5 ? position * .44 : .22 + (position - .5) * 1.46
}
const tailLayers = Array.from({ length: tailLayerCount }, (_, index) => {
  const start = index / tailLayerCount
  const previous = tailBrightness(start)
  const next = tailBrightness((index + 1) / tailLayerCount)
  return { fraction: 1 - start, opacity: (next - previous) / (1 - previous) }
})

function GenerationSignal({ d }: { d: string }) {
  const pathId = useId()
  const path = useRef<SVGPathElement>(null)
  const tail = useRef<SVGGElement>(null)
  useLayoutEffect(() => {
    if (path.current) tail.current?.style.setProperty('--wire-length', `${path.current.getTotalLength()}px`)
  }, [d])

  return <g className="canvas-generation-signal">
    <defs><path ref={path} id={pathId} d={d} /></defs>
    <g ref={tail} className="canvas-generation-tail" stroke="white" strokeLinecap="butt">
      {tailLayers.map(({ fraction, opacity }) => <use key={fraction} href={`#${pathId}`}
        strokeOpacity={opacity} style={{ '--tail-fraction': fraction } as CustomStyle} />)}
    </g>
    <g className="canvas-generation-head" style={{ offsetPath: `path("${d}")` }}>
      <image className="canvas-generation-spark" href={generationSpark} x={-5} y={-5.2} width={10} height={10.4} />
    </g>
  </g>
}

export const CanvasConnections = memo(function CanvasConnections({ nodes, connections, preview, imageStatus, canDisconnect, bounds }: {
  bounds: CanvasBounds
  nodes: ConnectionCard[]
  connections?: CanvasConnection[]
  preview?: ConnectionPreview
  imageStatus: (id: string) => ImageGenerationStatus | undefined
  canDisconnect: boolean
}) {
  if (!connections?.length && !preview) return null
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const grouped = preview && 'sourceIds' in preview
  const previewPaths = preview && (grouped ? preview.sourceIds : [preview.nodeId]).map((id) => {
    const source = byId.get(id)
    return source && <path key={id} className="canvas-connection-preview" data-preview-source-id={id}
      d={previewPath(anchor(source, preview.port), preview, byId)} />
  })

  return <>
    <svg className="canvas-connections" width="1" height="1" aria-hidden="true">
      {connections?.map(({ sourceId, targetId }) => {
        const source = byId.get(sourceId)
        const target = byId.get(targetId)
        if (!source || !target) return null
        const from = anchor(source, 'output')
        const to = anchor(target, 'input')
        if (!wireInWindow(from, to, bounds)) return null
        const d = connectionPath(from, to)
        const status = imageStatus(targetId)
        const generating = status?.running && !status.queued && status.upstreamIds.has(sourceId)
        return <g key={JSON.stringify([sourceId, targetId])}>
          <path data-source-id={sourceId} data-target-id={targetId} d={d}
            className={generating ? 'canvas-generation-connection' : undefined} />
          {generating && <GenerationSignal d={d} />}
          {canDisconnect && <path className="canvas-connection-hit" data-source={sourceId} data-target={targetId}
            d={d} vectorEffect="non-scaling-stroke" />}
        </g>
      })}
      {!grouped && previewPaths}
    </svg>
    {grouped && <svg className="canvas-connections canvas-connection-preview-layer" width="1" height="1" aria-hidden="true">
      {previewPaths}
    </svg>}
  </>
})
