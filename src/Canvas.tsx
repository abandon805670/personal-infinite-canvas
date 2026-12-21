import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, PointerEvent } from 'react'
import { artwork } from './artwork'
import type { ImageAssetStatus } from './assetLibraryData'
import { CanvasZoom, MAX_ZOOM, MIN_ZOOM, reduceMotion } from './CanvasZoom'
import { CanvasCardSelection } from './CanvasCardSelection'
import type { ImageEditor } from './CanvasCardSelection'
import { defaultBlurRadius } from './CanvasImageBlur'
import { useCanvasConnectionDisconnect } from './CanvasConnectionDisconnect'
import { CanvasImageCard } from './CanvasImageCard'
import type { CardEvents } from './CanvasImageCard'
import { previewEdge } from './canvasPreview'
import { previewPriority } from './canvasWindow'
import { useCanvasPrefetch } from './useCanvasPrefetch'
import { CanvasNodeZoom } from './canvasNodeZoom'
import { useCanvasWindow } from './useCanvasWindow'
import { CanvasTagIndicators } from './CanvasTagIndicators'
import { boundsBetween, boundsOverlap, CanvasSelectionFrame, cardBounds, Marquee, selectionFrame } from './CanvasMarquee'
import type { CanvasBounds } from './CanvasMarquee'
import { CanvasMediaCard, mediaNodeDimensions } from './CanvasMediaCard'
import { CanvasTextCard } from './CanvasTextCard'
import type { CanvasHistoryDirection, CanvasNodePositions } from './canvasHistory'
import type { ImageGenerationStatus } from './imageGeneration'
import type { ImageGridTile } from './imageGrid'
import type { ImageModelOption } from './settings/imageModels'
import { CanvasConnections, connectionEdges, imageCardPortIconSize, imageCardPortInset, portCenterFromEdge } from './CanvasConnections'
import type { AddNodeConnection, CanvasPort, ConnectionOrigin, ConnectionPreview, ConnectionStart } from './CanvasConnections'
import { imageCardBodyOffsetY, imageCardLabelGap, imageCardLabelHeight, imageNodeDimensions } from './imageCardGeometry'
import type { ImageCardLayout } from './imageCardGeometry'
import { batchUpstreamReferences, displayedImage, displayedImageResult, imageResultBatches } from './projects'
import type { CanvasConnection, CanvasPoint, CanvasProject, CanvasReference, CanvasViewport, ImageBatchSettings, ImageEditMode, ImageGenerationDraft, ImageNode, ImageResult, ImageSize, ImageSource, MediaNode, TextGenerationDraft } from './projects'
import { clamp, px, useUtilityHints } from './ui'
import type { CustomStyle } from './ui'
import { useImageCardResize } from './useImageCardResize'
import { batchResults, useImageBatchTransition } from './useImageBatchTransition'
import { hasReadableImageTransfer, transferredImages } from './WorkspaceImage'
import './canvas-generation.css'

const defaultZoom = 40
const gridReference = 200
const gridTileSize = 34
const gridStep = gridTileSize * defaultZoom / gridReference
const startViewport: CanvasViewport = { x: 0, y: 0, zoom: defaultZoom }
export function viewportNodeCenter(view = startViewport): CanvasPoint {
  return { x: view.x * defaultZoom / gridReference, y: view.y * defaultZoom / gridReference }
}
const noNodes: ImageNode[] = []
const noMediaNodes: MediaNode[] = []
const noSelection: string[] = []
const deleteKeys = new Set(['Backspace', 'Delete'])
const toolbarSelector = 'button.canvas-tool, .canvas-zoom'
const toolbarLabels = ['小地图', '节点连接线', '网格吸附', '重置视图', '放大/缩小画布']
const portFollowRange = 12
const connectionDragThreshold = 3
const marqueeDragThreshold = 3
// Screen pixels per millisecond keep the glide consistent at every zoom level.
const panVelocitySmoothingMs = 32
const panReleaseGraceMs = 40
const panReleaseWindowMs = 140
const panGlideDurationMs = 270
const minPanSpeed = .08
const maxPanSpeed = 1.6
const imageFitPadding = 24
const imageFitToolbarGap = 8

function isCanvasBackground(target: EventTarget | null, surface: HTMLElement | null) {
  return !!surface && (target === surface || (target instanceof SVGPathElement && target.classList.contains('canvas-connection-hit')))
}

type PortHover = (ConnectionStart | { port: 'selection'; nodeId?: undefined }) & CanvasPoint
type CardBounds = Pick<ImageCardLayout, 'id' | 'x' | 'y' | 'width' | 'height'>
type MarqueeDrag = { start: CanvasPoint; origin: CanvasPoint; preview?: CanvasBounds | null }
type PanDrag = { kind: 'pan'; pointer: CanvasPoint; velocity: CanvasPoint; lastMoveTime: number }

function samplePan(active: PanDrag, event: globalThis.PointerEvent) {
  const dx = event.clientX - active.pointer.x
  const dy = event.clientY - active.pointer.y
  if (!dx && !dy) return
  const elapsed = Math.max(1, event.timeStamp - active.lastMoveTime)
  // A single reported movement after a long hold belongs to the new stroke.
  const sampleMs = Math.min(elapsed, 2 * panVelocitySmoothingMs)
  const weight = 1 - Math.exp(-elapsed / panVelocitySmoothingMs)
  active.velocity.x += (dx / sampleMs - active.velocity.x) * weight
  active.velocity.y += (dy / sampleMs - active.velocity.y) * weight
  active.pointer = { x: event.clientX, y: event.clientY }
  active.lastMoveTime = event.timeStamp
}

function movedConnection(origin: CanvasPoint, point: CanvasPoint) {
  return Math.hypot(point.x - origin.x, point.y - origin.y) >= connectionDragThreshold
}

function nearestGridCoordinate(coordinate: number) {
  // A centered repeating background places its dots half a tile from the node layer's origin.
  return (Math.round(coordinate / gridStep + .5) - .5) * gridStep
}

function upstreamReferences(images: ImageNode[], media: MediaNode[], incoming: CanvasConnection[]): CanvasReference[] {
  const sources = new Set(incoming.map((edge) => edge.sourceId))
  if (!sources.size) return []
  const byId = new Map<string, ImageNode | MediaNode>([...images, ...media].map((node) => [node.id, node]))
  const references: CanvasReference[] = []
  for (const id of sources) {
    const node = byId.get(id)
    if (!node) continue
    if ('capability' in node) {
      if (node.capability === '文本') references.push({ id, name: node.name || 'Text', text: node.prompt })
    } else references.push({ id, source: displayedImage(node), name: node.name || '图片' })
  }
  return references
}

function portFollowOffset(card: HTMLElement, port: CanvasPort, x: number, y: number): CanvasPoint {
  const bounds = card.querySelector('.canvas-image-placeholder, .canvas-text-body')?.getBoundingClientRect()
  if (!bounds) return { x: 0, y: 0 }
  const direction = port === 'output' ? 1 : -1
  const edge = port === 'output' ? bounds.right : bounds.left
  const restX = edge + direction * portCenterFromEdge
  const maxOffset = Math.min(portFollowRange, Math.max(0, (bounds.height - imageCardPortIconSize) / 2))
  return {
    x: direction * Math.max((x - restX) * direction, -4),
    y: clamp(y - (bounds.top + bounds.height / 2), -maxOffset, maxOffset),
  }
}

function resizeTextCard(node: CanvasPoint & ImageSize, delta: CanvasPoint) {
  const width = Math.max(60, Math.round(node.width + delta.x))
  const height = Math.max(60, Math.round(node.height + delta.y))
  return { width, height, x: node.x + (width - node.width) / 2, y: node.y + (height - node.height) / 2 }
}

interface MapLayout {
  width: number
  height: number
  canvasWidth: number
  canvasHeight: number
}

function Minimap({ open, viewport, nodes, canvas }: {
  open: boolean; viewport: CanvasViewport; nodes: CardBounds[]
  canvas: React.RefObject<HTMLElement | null>
}) {
  const minimap = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<MapLayout>()

  useLayoutEffect(() => {
    const surface = canvas.current
    const map = minimap.current
    if (!open || !surface || !map) return
    const measure = () => {
      setLayout({
        width: map.clientWidth,
        height: map.clientHeight,
        canvasWidth: surface.clientWidth,
        canvasHeight: surface.clientHeight,
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(map)
    observer.observe(surface)
    return () => observer.disconnect()
  }, [open, canvas])

  const geometry = open && layout && layout.width > 16 && layout.height > 16 && layout.canvasWidth > 0 && layout.canvasHeight > 0
    ? mapGeometry(layout, viewport, nodes) : undefined
  return <div ref={minimap} className="canvas-minimap" id="canvas-minimap" role="img" aria-label="画布小地图" hidden={!open}>
    <div className="canvas-minimap-markers" aria-hidden="true">
      {geometry?.markers.map(({ id, left, top, width, height }) => <span key={id} className="canvas-minimap-marker" style={{ left, top, width, height }} />)}
    </div>
    <span className="canvas-minimap-viewport" aria-hidden="true" style={geometry?.frame} />
  </div>
}

function mapGeometry(layout: MapLayout, viewport: CanvasViewport, nodes: CardBounds[]) {
  const { width, height, canvasWidth, canvasHeight } = layout
  const { x, y, zoom } = viewport
  const scale = zoom / gridReference
  const halfViewWidth = canvasWidth / (2 * scale)
  const halfViewHeight = canvasHeight / (2 * scale)
  const innerWidth = width - 16
  const innerHeight = height - 16
  const toWorld = gridReference / defaultZoom
  const cards = nodes.map((node) => ({
    id: node.id,
    x: node.x * toWorld,
    y: (node.y + imageCardBodyOffsetY) * toWorld,
    width: node.width * toWorld,
    height: node.height * toWorld,
  }))
  let halfMapWidth = halfViewWidth + Math.abs(x)
  let halfMapHeight = halfViewHeight + Math.abs(y)
  for (const card of cards) {
    halfMapWidth = Math.max(halfMapWidth, Math.abs(card.x) + card.width / 2)
    halfMapHeight = Math.max(halfMapHeight, Math.abs(card.y) + card.height / 2)
  }

  const fitScale = Math.min(innerWidth / (2 * halfMapWidth), innerHeight / (2 * halfMapHeight))
  const screenFit = Math.min(innerWidth / canvasWidth, innerHeight / canvasHeight)
  const defaultFit = screenFit * defaultZoom / gridReference
  const referenceScale = 1.5 * defaultFit
  const centeredFit = screenFit * scale
  const mapScale = Math.min(referenceScale * centeredFit / (referenceScale + centeredFit), fitScale)
  const defaultViewportScale = screenFit * referenceScale / (referenceScale + defaultFit)

  return {
    markers: cards.map((card) => ({
      id: card.id,
      left: width / 2 + card.x * mapScale,
      top: height / 2 + card.y * mapScale,
      width: card.width * mapScale,
      height: card.height * mapScale,
    })),
    frame: {
      left: width / 2 + (x - halfViewWidth) * mapScale,
      top: height / 2 + (y - halfViewHeight) * mapScale,
      width: canvasWidth * defaultViewportScale,
      height: canvasHeight * defaultViewportScale,
      transform: `scale(${mapScale / (scale * defaultViewportScale)})`,
    },
  }
}

export interface CanvasProps {
  project: CanvasProject
  defaultImageDraft: ImageGenerationDraft
  imageAssetStatus: (node: ImageNode, result?: ImageResult) => ImageAssetStatus | undefined
  onAddImageAsset: (node: ImageNode, result?: ImageResult) => void
  onDuplicateResult: (node: ImageNode, result: ImageResult) => string | undefined
  onSaveImageEdit: (sourceId: string, mode: ImageEditMode, blob: Blob, size: ImageSize) => ImageNode | undefined
  onAddGridTiles: (sourceId: string, source: ImageSource, tiles: ImageGridTile[]) => boolean
  isPromptSaved: (node: ImageNode | MediaNode) => boolean
  onAddPromptAsset: (node: ImageNode | MediaNode) => void
  helpOpen: boolean
  pendingConnection?: ConnectionPreview
  enteringNodeIds: readonly string[]
  onCardEntered: (id: string) => void
  minimapOpen: boolean
  showConnections: boolean
  snapToGrid: boolean
  onMinimap: () => void
  onToggleConnections: () => void
  onToggleGridSnap: () => void
  onHelp: (anchor: HTMLElement) => void
  onAddMenu: (anchor: HTMLElement, click: CanvasPoint, position: CanvasPoint, connection?: AddNodeConnection) => void
  onImportImages: (position: CanvasPoint, files: File[]) => void
  onViewport: (viewport: CanvasViewport) => void
  onMoveNodes: (positions: CanvasNodePositions) => void
  onFinishMoveNodes: (origins: CanvasNodePositions) => void
  onUpdateNode: (id: string, update: (node: ImageNode) => ImageNode, change?: 'settings') => void
  onImageSize: (id: string, result: ImageResult, size: ImageSize) => void
  onUpdateMediaNode: (id: string, changes: Partial<MediaNode>, resizeGroup?: symbol) => void
  onDeleteNodes: (ids: readonly string[]) => void
  onHistory: (direction: CanvasHistoryDirection) => CanvasProject | undefined
  onConnect: (connections: CanvasConnection[]) => boolean
  onDisconnect: (connection: CanvasConnection) => void
  onDismissMenu: () => void
  imageStatus: (id: string) => ImageGenerationStatus | undefined
  onGenerateText: (id: string, model: ImageModelOption, draft: TextGenerationDraft, upstreamIds: ReadonlySet<string>) => void
  onGenerate: (id: string, model: ImageModelOption, settings: ImageBatchSettings, inputs: TextGenerationDraft) => void
}

type Drag = {
  pointerId: number
  target: HTMLElement
} & (
  | PanDrag
  | {
    kind: 'move'; pointer: CanvasPoint; origin: CanvasPoint; origins: CanvasNodePositions
    rawPosition: CanvasPoint; applied: CanvasPoint; cornerOffset: CanvasPoint
  }
  | { kind: 'connect'; start: ConnectionOrigin; origin: CanvasPoint; lastPoint?: CanvasPoint }
  | { kind: 'resize-text'; node: CardBounds; origin: CanvasPoint }
  | ({ kind: 'marquee' } & MarqueeDrag)
)

export function Canvas({
  project, defaultImageDraft, imageAssetStatus, onAddImageAsset, onDuplicateResult, onSaveImageEdit, onAddGridTiles, isPromptSaved, onAddPromptAsset,
  helpOpen, pendingConnection, enteringNodeIds, onCardEntered, minimapOpen, showConnections, snapToGrid,
  onMinimap, onToggleConnections, onToggleGridSnap, onHelp, onAddMenu, onImportImages, onViewport,
  onMoveNodes, onFinishMoveNodes, onUpdateNode, onImageSize, onUpdateMediaNode, onDeleteNodes, onHistory, onConnect, onDisconnect, onDismissMenu, imageStatus, onGenerate, onGenerateText,
}: CanvasProps) {
  const canvas = useRef<HTMLElement>(null)
  const nodeLayer = useRef<HTMLDivElement>(null)
  const selectedCard = useRef<HTMLElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag>(null)
  const consecutiveBackgroundPresses = useRef(0)
  const pastePoint = useRef<CanvasPoint>(undefined)
  const panReady = useRef(false)
  const [canPan, setCanPan] = useState(false)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const [imageEditor, setImageEditor] = useState<ImageEditor & { nodeId: string }>()
  const blurFilter = useId()
  const [blurRadius, setBlurRadius] = useState(defaultBlurRadius)
  const editor = imageEditor?.nodeId === selectedNode ? imageEditor : undefined
  const [expandedResultsNode, setExpandedResultsNode] = useState<string>()
  const [marqueeIds, setMarqueeIds] = useState(noSelection)
  const [marquee, setMarquee] = useState<CanvasBounds>()
  const [pickingReferences, setPickingReferences] = useState(false)
  const [renamingNode, setRenamingNode] = useState<string | null>(null)
  const [portHover, setPortHover] = useState<PortHover>()
  const [connectionPreview, setConnectionPreview] = useState<ConnectionPreview>()
  const [draggingNodes, setDraggingNodes] = useState<ReadonlySet<string>>()
  const [textResize, setTextResize] = useState<CardBounds>()
  const [panning, setPanning] = useState(false)
  const [zoomReadout, setZoomReadout] = useState(false)
  const zoomTimer = useRef<number>(undefined)
  const zoomHeld = useRef(false)
  const viewportFrame = useRef<number>(undefined)
  const arrivalOutline = useRef<Animation>(undefined)
  // Canvas is keyed by project id. Camera changes only need a local paint.
  const [viewport, setViewport] = useState(project.viewport ?? startViewport)
  const scale = viewport.zoom / gridReference
  const nodeScale = viewport.zoom / defaultZoom
  const [cardZoom] = useState(() => new CanvasNodeZoom(nodeScale))
  const current = useRef(viewport)
  const area = useCanvasWindow(canvas, viewportNodeCenter(viewport), nodeScale)
  const imageNodes = project.imageNodes ?? noNodes
  const mediaNodes = project.mediaNodes ?? noMediaNodes
  const resultsExpanded = selectedNode !== null && expandedResultsNode === selectedNode
  const expandedCard = resultsExpanded ? imageNodes.find(({ id }) => id === selectedNode) : undefined
  const incoming = useMemo(() => project.connections?.filter(({ sourceId, targetId }) => targetId === selectedNode && sourceId !== targetId) ?? [],
    [project.connections, selectedNode])
  const batchControls = useImageBatchTransition(expandedCard, onUpdateNode, incoming, defaultImageDraft)
  const { transition } = batchControls
  const previousBatch = transition?.from
  const upcomingBatch = transition?.to
  const previousResults = useMemo(() => previousBatch && batchResults(previousBatch), [previousBatch])
  const upcomingResults = useMemo(() => upcomingBatch && batchResults(upcomingBatch), [upcomingBatch])
  const nodes = useImageCardResize(imageNodes, transition?.phase === 'animating' ? transition.nodeId : undefined)
  useCanvasPrefetch(nodes, area, MIN_ZOOM / defaultZoom)
  const mediaCards = useMemo(() => mediaNodes.map((node) => ({
    ...node, ...mediaNodeDimensions(node), ...(textResize?.id === node.id ? textResize : undefined),
  })), [mediaNodes, textResize])
  const allCards = useMemo(() => [...nodes, ...mediaCards], [nodes, mediaCards])
  const connectionCards = useMemo(() => mediaCards.length
    ? [...nodes, ...mediaCards.filter(({ capability }) => capability === '文本')] : nodes, [nodes, mediaCards])
  const boxedIds = useMemo(() => new Set(marqueeIds), [marqueeIds])
  const boxedCards = useMemo(() => boxedIds.size ? allCards.filter(({ id }) => boxedIds.has(id)) : [], [allCards, boxedIds])
  const boxedSources = useMemo(() => boxedCards.filter(canConnectCard).map(({ id }) => id), [boxedCards])
  const groupFrame = selectionFrame(boxedCards.map(boundsForCard))
  const highlightedIds = marquee ? new Set(idsInMarquee(marquee))
    : connectionPreview && 'sourceIds' in connectionPreview ? boxedIds : undefined
  const selectedImage = useMemo(() => selectedNode ? nodes.find(({ id }) => id === selectedNode) : undefined, [nodes, selectedNode])
  const selectedText = mediaCards.find((node) => node.id === selectedNode && node.capability === '文本')
  const hasMultipleResults = selectedImage !== undefined &&
    imageResultBatches(selectedImage).reduce((count, batch) => count + batch.results.length, 0) > 1
  const liveReferences = useMemo(() => upstreamReferences(imageNodes, mediaNodes, incoming), [imageNodes, mediaNodes, incoming])
  const connectedReferences = useMemo(() => batchUpstreamReferences(selectedImage?.batchDraft, liveReferences, incoming),
    [selectedImage?.batchDraft, liveReferences, incoming])
  const connectedIds = useMemo(() => new Set(connectedReferences.filter((ref) => liveReferences.some(({ id }) => id === ref.id))
    .map(({ id }) => id)), [connectedReferences, liveReferences])

  useEffect(() => {
    if (!pickingReferences) return
    function exitPicking(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open], #popover.is-open')) return
      event.preventDefault()
      event.stopPropagation()
      setPickingReferences(false)
      canvas.current?.querySelector<HTMLButtonElement>('.canvas-reference-add')?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', exitPicking, true)
    return () => document.removeEventListener('keydown', exitPicking, true)
  }, [pickingReferences])

  function updateViewport(next: CanvasViewport) {
    // Accumulate every input delta immediately, including coalesced wheel events.
    current.current = next
    setViewport(next)
    onViewport(next)
  }

  function cancelViewportAnimation() {
    if (viewportFrame.current !== undefined) cancelAnimationFrame(viewportFrame.current)
    viewportFrame.current = undefined
    arrivalOutline.current?.cancel()
    arrivalOutline.current = undefined
  }

  const showZoom = useCallback(() => {
    setZoomReadout(true)
    window.clearTimeout(zoomTimer.current)
    if (!zoomHeld.current) zoomTimer.current = window.setTimeout(() => setZoomReadout(false), 400)
  }, [])

  const setZoomHolding = useCallback((pressed: boolean) => {
    zoomHeld.current = pressed
    showZoom()
  }, [showZoom])

  function updateZoom(zoom: number, anchor?: CanvasPoint) {
    const before = current.current
    if (!anchor || zoom === before.zoom) {
      if (zoom !== before.zoom) updateViewport({ ...before, zoom })
      return
    }
    const bounds = canvas.current!.getBoundingClientRect()
    const delta = gridReference * (1 / before.zoom - 1 / zoom)
    updateViewport({
      zoom,
      x: before.x + (anchor.x - bounds.left - bounds.width / 2) * delta,
      y: before.y + (anchor.y - bounds.top - bounds.height / 2) * delta,
    })
  }

  function animateViewport(next: CanvasViewport, {
    duration = 180, ease = (progress) => 1 - (1 - progress) ** 3, onEnd,
  }: { duration?: number; ease?: (progress: number) => number; onEnd?: () => void } = {}) {
    cancelViewportAnimation()
    const before = current.current
    if (reduceMotion() || (before.x === next.x && before.y === next.y && before.zoom === next.zoom)) {
      updateViewport(next)
      onEnd?.()
      return
    }
    const start = performance.now()
    function animate(now: number) {
      const progress = Math.min(1, (now - start) / duration)
      const remaining = 1 - ease(progress)
      const zoom = next.zoom + (before.zoom - next.zoom) * remaining
      // Interpolate card positions in screen pixels, even while the camera zooms.
      const panWeight = before.zoom * remaining / zoom
      updateViewport({
        x: next.x + (before.x - next.x) * panWeight,
        y: next.y + (before.y - next.y) * panWeight,
        zoom,
      })
      if (progress < 1) viewportFrame.current = requestAnimationFrame(animate)
      else {
        viewportFrame.current = undefined
        onEnd?.()
      }
    }
    viewportFrame.current = requestAnimationFrame(animate)
  }

  function reset() {
    showZoom()
    animateViewport(startViewport, { onEnd: showZoom })
  }

  function startPanInertia(active: PanDrag, releaseTime: number) {
    if (!panReady.current || reduceMotion()) return
    const speed = Math.hypot(active.velocity.x, active.velocity.y)
    const idleMs = Math.max(0, releaseTime - active.lastMoveTime)
    const remaining = clamp((panReleaseWindowMs - idleMs) / (panReleaseWindowMs - panReleaseGraceMs), 0, 1)
    const releaseSpeed = Math.min(speed, maxPanSpeed) * remaining
    if (releaseSpeed < minPanSpeed) return

    const view = current.current
    // Cubic ease-out starts at 3 × distance / duration, matching the release speed.
    const distance = releaseSpeed * panGlideDurationMs / 3 * gridReference / view.zoom
    animateViewport({
      ...view,
      x: view.x - active.velocity.x / speed * distance,
      y: view.y - active.velocity.y / speed * distance,
    }, { duration: panGlideDurationMs })
  }

  function highlightCenteredCard(id: string) {
    if (reduceMotion()) return
    viewportFrame.current = requestAnimationFrame(() => {
      viewportFrame.current = undefined
      const body = nodeLayer.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"] > .canvas-image-placeholder`)
      if (!body) return
      const width = px(1.25 * defaultZoom / current.current.zoom)
      const outline = (opacity: number) => `0 0 0 ${width} rgb(242 242 242 / ${opacity})`
      const animation = body.animate([
        { boxShadow: outline(0), easing: 'ease-out' },
        { boxShadow: outline(.72), offset: .18, easing: 'ease-out' },
        { boxShadow: outline(0) },
      ], 480)
      arrivalOutline.current = animation
      animation.onfinish = () => {
        if (arrivalOutline.current === animation) arrivalOutline.current = undefined
      }
    })
  }

  function centerImageCard(node: ImageNode | undefined) {
    if (!node) return
    const toWorld = gridReference / defaultZoom
    animateViewport({ x: node.x * toWorld, y: (node.y + imageCardBodyOffsetY) * toWorld, zoom: current.current.zoom }, {
      duration: 260,
      ease: (progress) => 1 - (1 - progress) ** 2,
      onEnd: () => highlightCenteredCard(node.id),
    })
  }

  function fitImageCard(node: ImageNode, toolbarClearance: number) {
    const surface = canvas.current
    if (!surface) return
    const view = surface.getBoundingClientRect()
    if (!view.width || !view.height) return
    const { width, height } = imageNodeDimensions(node)
    const topbar = surface.closest('.frame')?.querySelector('.topbar')?.getBoundingClientRect()
    const dock = toolbar.current?.getBoundingClientRect()
    const topInset = topbar ? Math.max(0, topbar.bottom - view.top) : 0
    const bottomInset = dock ? Math.max(0, view.bottom - dock.top) : 0

    const padding = Math.min(imageFitPadding, view.width / 8, view.height / 8)
    const halfHeight = view.height / 2
    const verticalInset = Math.min(halfHeight / 2, Math.max(topInset, bottomInset))
    const roomBelowToolbar = halfHeight - topInset - toolbarClearance - imageFitToolbarGap
    const scaleForToolbar = roomBelowToolbar >= halfHeight / 4
      ? 2 * roomBelowToolbar / height
      : Infinity // In a very short window, fitting the picture takes priority over the floating toolbar.
    const zoom = defaultZoom * Math.min(
      (view.width - 2 * padding) / width,
      2 * (halfHeight - verticalInset - padding) / height,
      scaleForToolbar,
    )
    if (!Number.isFinite(zoom) || zoom <= 0) return

    const toWorld = gridReference / defaultZoom
    showZoom()
    animateViewport({
      x: node.x * toWorld,
      y: (node.y + imageCardBodyOffsetY) * toWorld,
      zoom,
    }, {
      duration: 480,
      ease: (progress) => (1 - Math.cos(Math.PI * progress)) / 2,
      onEnd: showZoom,
    })
  }

  function finishDrag(pointerId?: number) {
    const active = drag.current
    if (!active || (pointerId !== undefined && active.pointerId !== pointerId)) return
    drag.current = null
    if (active.kind === 'connect') setConnectionPreview(undefined)
    else if (active.kind === 'marquee') setMarquee(undefined)
    else if (active.kind === 'resize-text') setTextResize(undefined)
    else {
      if (active.kind === 'move') onFinishMoveNodes(active.origins)
      setPanning(false)
      setDraggingNodes(undefined)
    }
    if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
  }

  function stopPan() {
    panReady.current = false
    setCanPan(false)
    if (drag.current?.kind === 'pan') finishDrag()
  }

  const editShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (editor || event.defaultPrevented || event.isComposing || event.altKey ||
        document.querySelector('dialog[open], #popover.is-open')) return
    const target = event.target
    if (target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
    const command = event.metaKey || event.ctrlKey
    if (deleteKeys.has(event.key) && !command && !event.shiftKey) {
      const ids = selectedNode ? [selectedNode] : marqueeIds
      if (!ids.length) return
      event.preventDefault()
      deleteSelectedCards(ids)
    } else if (command && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      finishDrag()
      const next = onHistory(event.shiftKey ? 'redo' : 'undo')
      if (!next) return
      const availableIds = new Set([...(next.imageNodes ?? noNodes), ...(next.mediaNodes ?? noMediaNodes)].map(({ id }) => id))
      if (selectedNode && !availableIds.has(selectedNode)) clearCardSelection()
      else setMarqueeIds((ids) => ids.every((id) => availableIds.has(id)) ? ids : ids.filter((id) => availableIds.has(id)))
    }
  })

  const pasteImages = useEffectEvent((event: ClipboardEvent) => {
    const surface = canvas.current
    if (!surface || !event.clipboardData || event.defaultPrevented ||
        document.querySelector('dialog[open], #popover.is-open')) return
    const target = event.target
    if (target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
    const files = transferredImages(event.clipboardData)
    if (!files.length) return

    const bounds = surface.getBoundingClientRect()
    const pointer = pastePoint.current
    const point = pointer && isCanvasBackground(document.elementFromPoint(pointer.x, pointer.y), surface)
      ? pointer : { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
    if (importImagesAt(point, files)) event.preventDefault()
  })

  const windowDragPointer = useEffectEvent((event: globalThis.PointerEvent) => {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    if (active.kind === 'pan') {
      if (event.type === 'pointercancel') {
        finishDrag(event.pointerId)
        return
      }
      if (event.buttons & 1 || event.type === 'pointerup') {
        const before = active.pointer
        for (const sample of event.getCoalescedEvents?.() ?? []) samplePan(active, sample)
        samplePan(active, event)
        const dx = active.pointer.x - before.x
        const dy = active.pointer.y - before.y
        if (dx || dy) {
          const view = current.current
          const toWorld = gridReference / view.zoom
          updateViewport({ ...view, x: view.x - dx * toWorld, y: view.y - dy * toWorld })
        }
      }
      if (!(event.buttons & 1)) {
        startPanInertia(active, event.timeStamp)
        finishDrag(event.pointerId)
      }
      return
    }
    if (active.kind !== 'resize-text') return
    const point = { x: event.clientX, y: event.clientY }
    if (event.type === 'pointermove') {
      setTextResize({ id: active.node.id, ...textSizeAt(active, point) })
      return
    }
    if (event.type === 'pointerup') commitTextSize(active.node, textSizeAt(active, point))
    finishDrag(event.pointerId)
  })

  const dismissSelection = useEffectEvent(() => {
    if (editor) return
    if (drag.current?.kind === 'connect' || drag.current?.kind === 'marquee' || drag.current?.kind === 'resize-text') finishDrag()
    else {
      setExpandedResultsNode(undefined)
      setSelectedNode(null)
      setMarqueeIds(noSelection)
    }
  })

  useEffect(() => {
    function keyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' && event.code !== 'Space') {
        if (deleteKeys.has(event.key) || event.metaKey || event.ctrlKey) editShortcut(event)
        return
      }
      const target = event.target
      if (!(target instanceof HTMLElement) || target.isContentEditable ||
          target.closest('input:not([type=range]), textarea, select') || document.querySelector('dialog[open]')) return
      if (event.key === 'Escape' && !document.querySelector('#popover.is-open')) {
        dismissSelection()
        return
      }
      if (event.code !== 'Space' || event.metaKey || event.ctrlKey || event.altKey ||
          target.closest('#popover[role=dialog], .canvas-card-ui, .canvas-disconnect, [data-canvas-result-control], .canvas-dock :is(button, .canvas-tag-node-list)')) return
      event.preventDefault()
      panReady.current = true
      setCanPan(true)
    }
    function keyUp(event: KeyboardEvent) {
      if (event.code !== 'Space' || !panReady.current) return
      if (drag.current?.kind === 'pan') startPanInertia(drag.current, event.timeStamp)
      stopPan()
    }
    function trackBackgroundPress(event: globalThis.PointerEvent) {
      // A native double-click can span two views. Record where each press began, before pointer capture.
      consecutiveBackgroundPresses.current = event.button === 0 && isCanvasBackground(event.target, canvas.current)
        ? Math.min(2, consecutiveBackgroundPresses.current + 1) : 0
    }
    function blur() {
      consecutiveBackgroundPresses.current = 0
      cancelViewportAnimation()
      finishDrag()
      stopPan()
      setPortHover(undefined)
    }
    document.addEventListener('keydown', keyDown)
    document.addEventListener('keyup', keyUp)
    document.addEventListener('paste', pasteImages)
    document.addEventListener('pointerdown', trackBackgroundPress, true)
    window.addEventListener('pointermove', windowDragPointer, true)
    window.addEventListener('pointerup', windowDragPointer, true)
    window.addEventListener('pointercancel', windowDragPointer, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('keydown', keyDown)
      document.removeEventListener('keyup', keyUp)
      document.removeEventListener('paste', pasteImages)
      document.removeEventListener('pointerdown', trackBackgroundPress, true)
      window.removeEventListener('pointermove', windowDragPointer, true)
      window.removeEventListener('pointerup', windowDragPointer, true)
      window.removeEventListener('pointercancel', windowDragPointer, true)
      window.removeEventListener('blur', blur)
      window.clearTimeout(zoomTimer.current)
      cancelViewportAnimation()
    }
  }, [])

  useEffect(() => {
    const element = canvas.current
    function wheel(event: WheelEvent) {
      const target = event.target
      if (!element || !(target instanceof Element) ||
          (target !== element && !nodeLayer.current?.contains(target) && !target.closest('.canvas-grid-preview, .canvas-disconnect')) ||
          (target instanceof Element && target.closest('.canvas-card-name-input, .canvas-media-configuration, .canvas-text-editor'))) return
      const zoom = event.metaKey || event.ctrlKey
      if (zoom ? !event.deltaY : !event.deltaX && !event.deltaY) return
      event.preventDefault()
      if (zoomHeld.current) return
      cancelViewportAnimation()
      setPortHover(undefined)
      const lineUnit = event.deltaMode === 1 ? 16 : 1
      const unitY = event.deltaMode === 2 ? element.clientHeight : lineUnit
      const view = current.current
      if (zoom) {
        const next = view.zoom * Math.exp(-event.deltaY * unitY * .002)
        showZoom()
        updateZoom(clamp(next, MIN_ZOOM, MAX_ZOOM), { x: event.clientX, y: event.clientY })
        return
      }
      const unitX = event.deltaMode === 2 ? element.clientWidth : lineUnit
      const shiftWheel = event.shiftKey && !event.deltaX
      const dx = shiftWheel ? event.deltaY : event.deltaX
      const dy = shiftWheel ? 0 : event.deltaY
      const toWorld = gridReference / view.zoom
      updateViewport({ ...view, x: view.x + dx * unitX * toWorld, y: view.y + dy * unitY * toWorld })
    }
    element?.addEventListener('wheel', wheel, { passive: false })
    return () => element?.removeEventListener('wheel', wheel)
  }, [onViewport, showZoom])

  const activeTool = useRef<HTMLElement>(null)
  function alignToolbarHint(group: HTMLElement, control: HTMLElement) {
    if (!control.offsetWidth) return
    const targets = Array.from(group.querySelectorAll(':scope > :is(' + toolbarSelector + ')'))
    const labels = group.querySelectorAll<HTMLElement>('.utility-tooltip > span')
    const label = labels[targets.indexOf(control)]
    if (!label) return
    labels.forEach((element) => element.classList.toggle('is-current', element === label))
    group.style.setProperty('--utility-center', px(control.offsetLeft + control.offsetWidth / 2))
    group.style.setProperty('--utility-size', px(control.offsetWidth))
    group.style.setProperty('--utility-height', px(control.offsetHeight))
    group.querySelector<HTMLElement>('.utility-tooltip')?.style.setProperty('--tooltip-label-width', px(label.offsetWidth))
  }
  const hints = useUtilityHints(':is(' + toolbarSelector + ')', (group, control) => {
    activeTool.current = control
    alignToolbarHint(group, control)
  })

  useEffect(() => {
    const bar = toolbar.current
    if (!bar) return
    const observer = new ResizeObserver(() => {
      if (activeTool.current) alignToolbarHint(bar, activeTool.current)
    })
    observer.observe(bar)
    return () => observer.disconnect()
  }, [])

  function connectionTarget(hit: Element | null, start: ConnectionOrigin) {
    const card = hit?.closest<HTMLElement>(':is(.canvas-image-node, .canvas-text-node)[data-node-id]')
    const nodeId = card?.dataset.nodeId
    if (!card || !nodeId || !nodeLayer.current?.contains(card)) return
    if ('sourceIds' in start ? start.sourceIds.includes(nodeId) : start.nodeId === nodeId) return
    if (start.port === 'output' && imageNodes.find(({ id }) => id === nodeId)?.uploadedSize) return
    return nodeId
  }

  function connectionHit({ x, y }: CanvasPoint) {
    const hit = document.elementFromPoint(x, y)
    if (!hit?.closest('.canvas-card-ui')) return hit
    // These controls hide during a connection, but their render may lag behind a quick release.
    return document.elementsFromPoint(x, y).find((element) => !element.closest('.canvas-card-ui')) ?? null
  }

  function updateConnection(surface: HTMLElement, start: ConnectionOrigin, point: CanvasPoint) {
    const bounds = surface.getBoundingClientRect()
    setConnectionPreview({
      ...start,
      targetId: connectionTarget(connectionHit(point), start),
      point: { x: point.x - bounds.left - bounds.width / 2, y: point.y - bounds.top - bounds.height / 2 },
    })
  }

  function begin(event: PointerEvent<HTMLElement>) {
    if (drag.current || event.button !== 0 || ((editor || pickingReferences) && !panReady.current)) return
    const element = event.target as Element
    if (element.closest('.canvas-card-name-input, .canvas-media-delete, .canvas-text-editor')) return
    if (!panReady.current && element.closest('[data-canvas-result-control]')) return
    const node = element.closest<HTMLElement>('.canvas-image-node, .canvas-media-node')
    const groupPort = element.closest('.canvas-selection-port')
    const surface = event.currentTarget
    const background = isCanvasBackground(event.target, surface)
    if (!node && !groupPort && !background) return
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused.matches('.canvas-card-name-input')) focused.blur()
    const port = element.closest<HTMLElement>('[data-canvas-port]')?.dataset.canvasPort
    if (!panReady.current && !port && element.closest('.canvas-image-port-hotspot')) return
    const pointer = { x: event.clientX, y: event.clientY }
    const target = panReady.current ? surface : element.closest<HTMLElement>('.canvas-text-body') ?? node ?? surface
    const nodeId = panReady.current ? undefined : node?.dataset.nodeId
    const boxed = nodeId !== undefined && boxedIds.has(nodeId)
    if (element.closest('.canvas-media-configuration') && (!boxed || element.closest('input, textarea, select, button, label'))) return
    event.preventDefault()
    canvas.current?.focus({ preventScroll: true })
    cancelViewportAnimation()
    onDismissMenu()
    if (nodeId && element.closest('.canvas-text-resize')) {
      const card = mediaCards.find(({ id }) => id === nodeId)
      if (!card) return
      drag.current = { kind: 'resize-text', pointerId: event.pointerId, target: surface, node: card, origin: pointer }
      const { id, x, y, width, height } = card
      setTextResize({ id, x, y, width, height })
      surface.setPointerCapture(event.pointerId)
      return
    }
    let start: ConnectionOrigin | undefined
    if (!panReady.current && groupPort && boxedSources.length) {
      start = { sourceIds: boxedSources, port: 'output' }
    } else if (nodeId && (port === 'input' || port === 'output')) {
      start = { nodeId, port }
    }
    if (start) {
      drag.current = { kind: 'connect', pointerId: event.pointerId, target: surface, start, origin: pointer }
      surface.setPointerCapture(event.pointerId)
      return
    }
    if (!panReady.current && background) {
      clearCardSelection()
      const origin = canvasPosition(pointer)
      if (origin && event.pointerType !== 'touch') {
        drag.current = { kind: 'marquee', pointerId: event.pointerId, target: surface, start: pointer, origin }
        surface.setPointerCapture(event.pointerId)
      }
      return
    }
    setPortHover(undefined)
    const image = nodeId ? nodes.find(({ id }) => id === nodeId) : undefined
    const origin = image ?? (nodeId ? mediaCards.find(({ id }) => id === nodeId) : undefined)
    if (origin) {
      const { width, height } = origin
      const position = { x: origin.x, y: origin.y }
      const moving = boxed ? [...imageNodes, ...mediaNodes].filter(({ id }) => boxedIds.has(id)) : [origin]
      const origins = new Map(moving.map(({ id, x, y }) => [id, { x, y }]))
      drag.current = {
        kind: 'move', pointerId: event.pointerId, target, pointer,
        origin: position, origins, rawPosition: position, applied: position,
        cornerOffset: { x: -width / 2, y: imageCardBodyOffsetY - height / 2 },
      }
      setDraggingNodes(new Set(origins.keys()))
      if (!boxed) selectCard(origin.id)
    } else {
      drag.current = { kind: 'pan', pointerId: event.pointerId, target, pointer,
        velocity: { x: 0, y: 0 }, lastMoveTime: event.timeStamp }
    }
    target.setPointerCapture(event.pointerId)
    setPanning(!origin)
  }

  function trackPortHover(event: PointerEvent<HTMLElement>) {
    if (drag.current) return
    const hotspot = pickingReferences || event.pointerType === 'touch' || panReady.current
      ? null : (event.target as Element).closest<HTMLElement>('[data-port-hotspot], .canvas-selection-port')
    const bounds = hotspot?.getBoundingClientRect()
    const { clientX: x, clientY: y } = event
    const inside = bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
    const card = inside ? hotspot?.closest<HTMLElement>('[data-node-id]') : null
    const nodeId = card?.dataset.nodeId
    const port = hotspot?.dataset.portHotspot
    let next: PortHover | undefined
    if (inside && hotspot?.classList.contains('canvas-selection-port')) {
      next = {
        port: 'selection',
        x: clamp(x - (bounds.left + bounds.right) / 2, -portFollowRange, portFollowRange),
        y: clamp(y - (bounds.top + bounds.bottom) / 2, -portFollowRange, portFollowRange),
      }
    } else if (card && nodeId && (port === 'input' || port === 'output')) {
      next = { nodeId, port, ...portFollowOffset(card, port, x, y) }
    }
    setPortHover((previous) => previous?.nodeId === next?.nodeId && previous?.port === next?.port &&
      previous?.x === next?.x && previous?.y === next?.y ? previous : next)
  }

  function move(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === 'mouse') pastePoint.current = { x: event.clientX, y: event.clientY }
    const active = drag.current
    if (!active) {
      trackPortHover(event)
      return
    }
    if (event.pointerId !== active.pointerId) return
    if (active.kind === 'connect') {
      const point = { x: event.clientX, y: event.clientY }
      if (!active.lastPoint) {
        if (!movedConnection(active.origin, point)) return
        setPortHover(undefined)
      }
      active.lastPoint = point
      updateConnection(event.currentTarget, active.start, point)
      return
    }
    if (active.kind === 'marquee') {
      const preview = marqueeAt(active, { x: event.clientX, y: event.clientY })
      active.preview = preview ?? null
      setMarquee(preview)
      return
    }
    if (active.kind !== 'move') return
    const dx = event.clientX - active.pointer.x
    const dy = event.clientY - active.pointer.y
    if (!dx && !dy) return
    active.pointer = { x: event.clientX, y: event.clientY }
    const view = current.current
    const scale = view.zoom / defaultZoom
    // Keep the unsnapped position so even small pointer movements accumulate across grid cells.
    const position = { x: active.rawPosition.x + dx / scale, y: active.rawPosition.y + dy / scale }
    active.rawPosition = position
    const offset = active.cornerOffset
    const next = snapToGrid ? {
      x: nearestGridCoordinate(position.x + offset.x) - offset.x,
      y: nearestGridCoordinate(position.y + offset.y) - offset.y,
    } : position
    if (next.x !== active.applied.x || next.y !== active.applied.y) {
      active.applied = next
      const offset = { x: next.x - active.origin.x, y: next.y - active.origin.y }
      onMoveNodes(new Map(Array.from(active.origins, ([id, origin]) =>
        [id, { x: origin.x + offset.x, y: origin.y + offset.y }])))
    }
  }

  const gridPeriod = gridTileSize * scale
  const surfaceStyle: CustomStyle = {
    // Moving the grid must not invalidate inherited properties on every card.
    backgroundPosition: `calc(50% + ${px(-viewport.x * scale % gridPeriod - 2 * scale)}) calc(50% + ${px(-viewport.y * scale % gridPeriod - 2 * scale)})`,
    backgroundSize: `${px(gridPeriod)} ${px(gridPeriod)}`,
  }
  const layerStyle: CustomStyle = {
    transform: `translate(${px(-viewport.x * scale)}, ${px(-viewport.y * scale)}) scale(${nodeScale})`,
    '--canvas-image-label-gap': px(imageCardLabelGap),
    '--canvas-image-label-height': px(imageCardLabelHeight),
    '--canvas-image-port-inset': px(imageCardPortInset),
    '--canvas-port-icon-radius': px(imageCardPortIconSize / 2),
  }
  const worldPreview = connectionPreview && {
    ...connectionPreview,
    point: {
      x: (connectionPreview.point.x + viewport.x * scale) / nodeScale,
      y: (connectionPreview.point.y + viewport.y * scale) / nodeScale,
    },
  }

  function canvasPosition(point: CanvasPoint) {
    const origin = nodeLayer.current?.getBoundingClientRect()
    if (origin) return { x: (point.x - origin.left) / nodeScale, y: (point.y - origin.top) / nodeScale }
  }

  function marqueeAt({ start, origin }: MarqueeDrag, point: CanvasPoint) {
    if (Math.hypot(point.x - start.x, point.y - start.y) < marqueeDragThreshold) return
    const position = canvasPosition(point)
    if (position) return boundsBetween(origin, position)
  }

  function canConnectCard(card: typeof allCards[number]) {
    return !('capability' in card) || card.capability === '文本'
  }

  function boundsForCard(card: typeof allCards[number]) {
    return cardBounds(card, canConnectCard(card) ? 1 / nodeScale : 1)
  }

  function idsInMarquee(bounds: CanvasBounds) {
    // A selection is a query over the model, including cards beyond the mounted area.
    return allCards.filter(card => boundsOverlap(bounds, boundsForCard(card))).map(({ id }) => id)
  }

  function openAddMenuAt(anchor: HTMLElement, point: CanvasPoint, connection?: AddNodeConnection) {
    const position = canvasPosition(point)
    if (position) onAddMenu(anchor, point, position, connection)
  }

  function importImagesAt(point: CanvasPoint, files: File[]) {
    const position = canvasPosition(point)
    if (!position || !files.length) return false
    onImportImages(position, files)
    return true
  }

  function dragFilesOver(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const allowed = isCanvasBackground(event.target, event.currentTarget) && hasReadableImageTransfer(event.dataTransfer)
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
  }

  function dropFiles(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (isCanvasBackground(event.target, event.currentTarget)) {
      importImagesAt({ x: event.clientX, y: event.clientY }, transferredImages(event.dataTransfer))
    }
  }

  function stopPointer(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId || active.kind === 'resize-text' || active.kind === 'pan') return
    const pointer = { x: event.clientX, y: event.clientY }
    if (active.kind === 'connect') {
      const point = event.type === 'lostpointercapture' ? active.lastPoint ?? pointer : pointer
      if (active.lastPoint || movedConnection(active.origin, point)) {
        const hit = connectionHit(point)
        const targetId = connectionTarget(hit, active.start)
        const grouped = 'sourceIds' in active.start
        if (targetId) {
          if (onConnect(connectionEdges(active.start, targetId)) && grouped) setMarqueeIds(noSelection)
        } else if (isCanvasBackground(hit, event.currentTarget)) {
          openAddMenuAt(event.currentTarget, point, { origin: active.start, onConnected: selectCard })
        }
      }
    } else if (active.kind === 'marquee') {
      // Commit the same bounds used for highlighting. Use the release point if no move was delivered.
      const bounds = active.preview === undefined ? marqueeAt(active, pointer) : active.preview
      if (bounds) setMarqueeIds(idsInMarquee(bounds))
    } else if (active.kind === 'move') move(event)
    finishDrag(event.pointerId)
  }
  function textSizeAt(active: Extract<Drag, { kind: 'resize-text' }>, point: CanvasPoint) {
    const scale = current.current.zoom / defaultZoom
    return resizeTextCard(active.node, {
      x: (point.x - active.origin.x) / scale, y: (point.y - active.origin.y) / scale,
    })
  }

  function commitTextSize(node: CardBounds, { width, height, x, y }: CanvasPoint & ImageSize, group?: symbol) {
    if (width !== node.width || height !== node.height) onUpdateMediaNode(node.id, { x, y, size: { width, height } }, group)
  }
  const cancelPointer = (event: PointerEvent<HTMLElement>) => finishDrag(event.pointerId)
  function losePointerCapture(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    // Pan and resize continue to receive pointer events on the window after losing capture.
    if (active?.kind === 'pan') {
      if (active.pointerId === event.pointerId && !(event.buttons & 1)) {
        startPanInertia(active, event.timeStamp)
        finishDrag(event.pointerId)
      }
      return
    }
    if (active?.kind === 'resize-text') return
    if (event.buttons === 0 && ((active?.kind === 'marquee' && active.preview) ||
        (active?.kind === 'connect' && active.lastPoint))) stopPointer(event)
    else finishDrag(event.pointerId)
  }
  function hoverStyle(port: PortHover['port'], nodeId?: string): CustomStyle | undefined {
    if (!portHover || portHover.port !== port || portHover.nodeId !== nodeId) return
    return { '--canvas-port-shift-x': px(portHover.x), '--canvas-port-shift-y': px(portHover.y) }
  }

  function selectCard(id: string) {
    if (editor) return
    setMarqueeIds(noSelection)
    if (id !== selectedNode) setExpandedResultsNode(undefined)
    setSelectedNode(id)
  }

  function referencePickAction(id: string) {
    if (!pickingReferences || !selectedNode || id === selectedNode || connectedIds.has(id)) return
    return () => {
      if (!panReady.current) onConnect([{ sourceId: id, targetId: selectedNode }])
    }
  }

  function toggleResults() {
    if (!hasMultipleResults || !selectedImage || editor || pickingReferences || panReady.current) return
    setExpandedResultsNode(resultsExpanded ? undefined : selectedImage.id)
  }

  function startRename(id: string) {
    if (panReady.current || editor || pickingReferences) return
    selectCard(id)
    setRenamingNode(id)
  }

  function finishRename(id: string) {
    setRenamingNode((current) => current === id ? null : current)
  }

  function clearCardSelection() {
    setExpandedResultsNode(undefined)
    setSelectedNode(null)
    setMarqueeIds(noSelection)
    setRenamingNode(null)
    setPickingReferences(false)
    setPortHover(undefined)
    canvas.current?.focus({ preventScroll: true })
  }

  function deleteSelectedCards(ids: readonly string[]) {
    if (editor) return
    finishDrag()
    onDeleteNodes(ids)
    clearCardSelection()
  }

  const canDisconnect = showConnections && !canPan && !panning && !draggingNodes && !marquee &&
    !connectionPreview && !pendingConnection && !pickingReferences && !editor
  const disconnectButton = useCanvasConnectionDisconnect(canvas, project.connections, viewport, canDisconnect, onDisconnect)
  const selectionProps = {
    canvas, card: selectedCard, viewport, nodeScale, connectedReferences, pickingReferences,
    status: selectedNode ? imageStatus(selectedNode) : undefined,
    onDisconnect: (sourceId: string) => {
      if (!selectedNode) return
      if (connectedIds.has(sourceId)) onDisconnect({ sourceId, targetId: selectedNode })
      else onUpdateNode(selectedNode, (node) => {
        const draft = node.batchDraft
        if (!draft) return node
        const upstreamReferences = draft.settings.upstreamReferences.filter(({ id }) => id !== sourceId)
        return { ...node, batchDraft: { ...draft, settings: { ...draft.settings, upstreamReferences } } }
      })
    },
    onReferencePickingChange: (active: boolean) => {
      setPortHover(undefined)
      setPickingReferences(active)
    },
  }

  // Keep event dispatch current without forcing every unchanged image to render on
  // a workspace update. Render-time values (including the asset status) remain props.
  const events: CardEvents = { onUpdateNode, onImageSize, onAddImageAsset, onDuplicateResult,
    selectCard, startRename, finishRename, toggleResults, referencePickAction }
  const cardEvents = useRef(events)
  useLayoutEffect(() => { cardEvents.current = events })
  const jumpToTag = useCallback((id: string) => centerImageCard(imageNodes.find(image => image.id === id)),
    [imageNodes, onViewport])
  const activeBatch = resultsExpanded ? batchControls : undefined
  const activeAssets = resultsExpanded ? imageAssetStatus : undefined
  const imageCards = useMemo(() => {
    const entering = new Set(enteringNodeIds)
    return nodes.map(node => {
      const { id } = node
      const selected = id === selectedNode
      const dragging = draggingNodes?.has(id) ?? false
      const source = connectionPreview?.nodeId === id
      const target = connectionPreview?.targetId === id
      const bounds = cardBounds(node, 1 / area.scale)
      if (!selected && !dragging && !source && !target && !entering.has(id) && id !== renamingNode &&
          !boundsOverlap(area, bounds)) return null
      const size = displayedImageResult(node)?.size
      const pixels = Math.max(node.width, node.height) * area.scale * area.pixelRatio
      return <CanvasImageCard zoom={cardZoom} priority={previewPriority(area, bounds)}
        previewTier={size ? previewEdge(size, pixels) : 0} key={id} node={node} selected={selected} selectedCard={selectedCard}
        events={cardEvents} panReady={panReady} entering={entering.has(id)} dragging={dragging}
        boxed={boxedIds.has(id)} highlighted={highlightedIds?.has(id) ?? false}
        renaming={renamingNode === id} pickingReferences={pickingReferences}
        pickReference={pickingReferences && !!selectedNode && !selected && !connectedIds.has(id)}
        target={target} connectingPort={source ? connectionPreview.port : undefined}
        hover={portHover?.nodeId === id ? portHover : undefined}
        editing={selected ? editor : undefined} blurFilter={blurFilter} blurRadius={selected ? blurRadius : undefined}
        status={imageStatus(id)} expanded={selected && resultsExpanded}
        batchControls={selected ? activeBatch : undefined} imageAssetStatus={selected ? activeAssets : undefined}
        previousResults={selected ? previousResults : undefined} upcomingResults={selected ? upcomingResults : undefined} />
    })
  }, [nodes, area, cardZoom, enteringNodeIds, selectedNode, draggingNodes, connectionPreview, renamingNode, boxedIds,
    highlightedIds, pickingReferences, connectedIds, portHover, editor, blurFilter, blurRadius, imageStatus,
    resultsExpanded, activeBatch, activeAssets, previousResults, upcomingResults])

  // Attach after the cards commit, before the sibling toolbar measures their labels.
  // Panning inside the mounted window keeps the same ref and does no per-card work.
  const attachLayer = useCallback((layer: HTMLDivElement | null) => {
    nodeLayer.current = layer
    if (layer) cardZoom.update(nodeScale)
  }, [nodeScale, cardZoom])

  return <section ref={canvas} className={['canvas', canPan && 'is-pan-ready', panning && 'is-panning', pickingReferences && 'is-picking-reference',
    draggingNodes && 'is-dragging-node', connectionPreview && 'is-connecting', marquee && 'is-marquee-dragging'].filter(Boolean).join(' ')}
    id="canvas" aria-labelledby="canvas-title" tabIndex={-1} style={surfaceStyle}
    onPointerDown={begin} onPointerMove={move} onPointerUp={stopPointer} onPointerCancel={cancelPointer} onLostPointerCapture={losePointerCapture}
    onDragOver={dragFilesOver} onDrop={dropFiles}
    onPointerOver={trackPortHover}
    onPointerLeave={() => {
      pastePoint.current = undefined
      setPortHover(undefined)
    }}
    onDoubleClick={(event) => {
      if (event.button !== 0 || panReady.current || editor || pickingReferences) return
      const target = event.target
      if (isCanvasBackground(target, event.currentTarget)) {
        if (consecutiveBackgroundPresses.current < 2) return
        openAddMenuAt(event.currentTarget, { x: event.clientX, y: event.clientY })
        return
      }
      if (!(target instanceof Element) || !nodeLayer.current?.contains(target)) return
      // Pointer capture can retarget the double click to the card.
      const hit = target.matches('[data-node-id]') ? document.elementFromPoint(event.clientX, event.clientY) : target
      if (!hit?.matches('.canvas-card-name') || !target.contains(hit)) return
      const id = hit.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
      if (id) startRename(id)
    }}>
    <h1 className="canvas-title" id="canvas-title">{project.name}</h1>
    <div ref={attachLayer} className="canvas-nodes" id="canvas-nodes" style={layerStyle}
      onAnimationEnd={(event) => {
        const card = event.target
        if (event.animationName === 'canvas-image-enter' && card instanceof HTMLElement && card.dataset.nodeId) {
          onCardEntered(card.dataset.nodeId)
        }
      }}>
      {groupFrame && <CanvasSelectionFrame uiScale={1 / nodeScale} bounds={groupFrame} count={boxedCards.length} canConnect={boxedSources.length > 0}
        portStyle={hoverStyle('selection')} onDelete={() => deleteSelectedCards(marqueeIds)} />}
      <CanvasConnections bounds={area} nodes={connectionCards} connections={showConnections ? project.connections : undefined}
        preview={worldPreview ?? pendingConnection} imageStatus={imageStatus} canDisconnect={canDisconnect} />
      {imageCards}
      {mediaCards.map((node) => node.capability === '文本'
        ? <CanvasTextCard key={node.id} uiScale={1 / nodeScale} cardRef={node.id === selectedNode ? selectedCard : undefined} node={node} selected={node.id === selectedNode}
          boxed={boxedIds.has(node.id)} highlighted={highlightedIds?.has(node.id) ?? false}
          entering={enteringNodeIds.includes(node.id)} dragging={draggingNodes?.has(node.id) ?? false}
          pickingReferences={pickingReferences} onPickReference={referencePickAction(node.id)}
          renaming={renamingNode === node.id} resizing={textResize?.id === node.id}
          connectingPort={node.id === connectionPreview?.nodeId ? connectionPreview.port : undefined}
          connectionTarget={node.id === connectionPreview?.targetId}
          portFollowing={node.id === portHover?.nodeId}
          portStyle={(port) => hoverStyle(port, node.id)} onSelect={() => selectCard(node.id)}
          onStartRename={() => startRename(node.id)} onFinishRename={(name) => {
            if (name) onUpdateMediaNode(node.id, { name })
            finishRename(node.id)
          }}
          onUpdate={(prompt) => onUpdateMediaNode(node.id, { prompt })}
          onResize={(delta, group) => commitTextSize(node, resizeTextCard(node, delta), group)} />
        : <CanvasMediaCard key={node.id} node={node} selected={node.id === selectedNode}
        boxed={boxedIds.has(node.id)} highlighted={highlightedIds?.has(node.id) ?? false}
        entering={enteringNodeIds.includes(node.id)} dragging={draggingNodes?.has(node.id) ?? false} inert={pickingReferences}
        onSelect={() => selectCard(node.id)} onDelete={() => deleteSelectedCards([node.id])}
        onUpdate={(changes) => onUpdateMediaNode(node.id, changes)} />)}
      {marquee && <Marquee bounds={marquee} />}
    </div>
    {disconnectButton}
    {selectedImage && <CanvasCardSelection {...selectionProps} key={selectedImage.id} kind="image" node={selectedImage}
      defaultDraft={defaultImageDraft}
      onUpdate={(update, change) => onUpdateNode(selectedImage.id, update, change)}
      resultsExpanded={resultsExpanded}
      assetStatus={imageAssetStatus(selectedImage)} onAddAsset={() => onAddImageAsset(selectedImage)}
      promptSaved={isPromptSaved(selectedImage)} onAddPromptAsset={() => onAddPromptAsset(selectedImage)}
      editor={editor} blurRadius={blurRadius} onBlurRadiusChange={setBlurRadius}
      onFitImage={(toolbarClearance) => fitImageCard(selectedImage, toolbarClearance)}
      onStartEditor={(mode, result) => {
        setExpandedResultsNode(undefined)
        if (mode === 'blur') setBlurRadius(defaultBlurRadius)
        setImageEditor({ mode, nodeId: selectedImage.id, result })
      }}
      onCloseEditor={() => setImageEditor(undefined)}
      onSaveImageEdit={(blob, size) => {
        if (!editor) return false
        const added = onSaveImageEdit(selectedImage.id, editor.mode, blob, size)
        if (!added) return false
        setImageEditor(undefined)
        setSelectedNode(added.id)
        canvas.current?.focus({ preventScroll: true })
        centerImageCard(added)
        return true
      }}
      onStartGridSplit={() => setExpandedResultsNode(undefined)}
      onSendGrid={(source, tiles) => {
        if (!onAddGridTiles(selectedImage.id, source, tiles)) return false
        clearCardSelection()
        return true
      }}
      onDelete={() => deleteSelectedCards([selectedImage.id])}
      onGenerate={(model, settings, inputs) => onGenerate(selectedImage.id, model, settings, inputs)} />}
    {selectedText && <CanvasCardSelection {...selectionProps} key={selectedText.id} kind="text" node={selectedText}
      assetStatus={isPromptSaved(selectedText) ? 'saved' : undefined} onAddAsset={() => onAddPromptAsset(selectedText)}
      onDelete={() => deleteSelectedCards([selectedText.id])}
      onDraft={(textGeneration) => onUpdateMediaNode(selectedText.id, { textGeneration })}
      onModel={(modelKey) => onUpdateMediaNode(selectedText.id, { modelKey })}
      onGenerate={(model, draft, upstreamIds) => onGenerateText(selectedText.id, model, draft, upstreamIds)} />}
    <div className="canvas-dock">
      <Minimap open={minimapOpen} viewport={viewport} nodes={allCards} canvas={canvas} />
      <div className="canvas-dock-controls">
        <div ref={toolbar} className="canvas-toolbar" role="group" aria-label="画布工具" {...hints}>
          <button type="button" className="canvas-tool" data-action="canvas-minimap" aria-label={toolbarLabels[0]} aria-controls="canvas-minimap" aria-pressed={minimapOpen} onClick={onMinimap}>
            <img src={artwork.minimap} alt="" width="20" height="20" />
          </button>
          <button type="button" className="canvas-tool" aria-label={toolbarLabels[1]} aria-pressed={showConnections} onClick={onToggleConnections}>
            <img src={artwork.connections} alt="" width="20" height="20" />
          </button>
          <button type="button" className="canvas-tool" aria-label={toolbarLabels[2]} aria-pressed={snapToGrid} onClick={onToggleGridSnap}>
            <img src={artwork.snap} alt="" width="20" height="20" />
          </button>
          <button type="button" className="canvas-tool" data-action="canvas-reset" aria-label={toolbarLabels[3]} onClick={reset}>
            <img src={artwork.reset} alt="" width="20" height="20" />
          </button>
          <CanvasZoom zoom={viewport.zoom} visible={zoomReadout} onDragChange={setZoomHolding} onZoom={(zoom) => {
            cancelViewportAnimation()
            showZoom()
            updateZoom(zoom)
          }} />
          <span className="utility-tooltip" aria-hidden="true">{toolbarLabels.map((label) => <span key={label}>{label}</span>)}</span>
        </div>
        <button type="button" className="canvas-help" data-action="canvas-help" aria-label="快捷键" aria-haspopup="dialog" aria-controls={helpOpen ? 'popover' : undefined} aria-expanded={helpOpen} onClick={(event) => onHelp(event.currentTarget)}>
          <img src={artwork.help} alt="" width="24" height="24" />
          <span className="utility-tooltip" aria-hidden="true"><span>快捷键</span></span>
        </button>
      </div>
      <CanvasTagIndicators nodes={imageNodes} onJumpToNode={jumpToTag} />
    </div>
  </section>
}
