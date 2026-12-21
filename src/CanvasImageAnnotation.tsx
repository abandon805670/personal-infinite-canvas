import { useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { renderEditedPng } from './imageEdit'
import { ImageEditActions, useImageEditSave } from './ImageEditActions'
import type { CanvasPoint, ImageSize, ImageSource } from './projects'

export type AnnotationTool = '画笔' | '矩形' | '橡皮擦'
const maxStrokeWidth = 100
type Stroke = { tool: AnnotationTool; color: string; width: number; points: CanvasPoint[] }
type RectanglePreview = { x: number; y: number; width: number; height: number; stroke: string; strokeWidth: number }

function paint(context: CanvasRenderingContext2D, stroke: Stroke, start = 0) {
  const { tool, color, width, points } = stroke
  const first = points[start]
  context.globalCompositeOperation = tool === '橡皮擦' ? 'destination-out' : 'source-over'
  context.fillStyle = context.strokeStyle = color
  context.lineJoin = context.lineCap = 'round'
  context.lineWidth = width
  if (tool === '矩形') {
    const last = points.at(-1)!
    context.strokeRect(first.x, first.y, last.x - first.x, last.y - first.y)
  } else if (points.length === 1) {
    context.beginPath()
    context.arc(first.x, first.y, width / 2, 0, Math.PI * 2)
    context.fill()
  } else {
    context.beginPath()
    context.moveTo(first.x, first.y)
    for (let i = start + 1; i < points.length; i++) context.lineTo(points[i].x, points[i].y)
    context.stroke()
  }
}

// The card displays a centered cover crop. Store edits in original image pixels even during zoom.
function imageCoordinates(canvas: HTMLCanvasElement) {
  const box = canvas.getBoundingClientRect()
  const scale = Math.max(box.width / canvas.width, box.height / canvas.height)
  const left = box.left + (box.width - canvas.width * scale) / 2
  const top = box.top + (box.height - canvas.height * scale) / 2
  return { scale, point: (x: number, y: number) => ({ x: (x - left) / scale, y: (y - top) / scale }) }
}

export function CanvasImageAnnotation({ card, tool, source, color, colorControl, onSave }: {
  card: RefObject<HTMLElement | null>; tool: AnnotationTool; source: ImageSource
  color: string; colorControl: ReactNode
  onSave: (blob: Blob, size: ImageSize) => boolean
}) {
  const layer = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ pointerId: number; stroke: Stroke }>(null)
  const { pending, saving, error, setError, save: saveImage } = useImageEditSave(source, onSave, '标注已保留，可再次保存。')
  const [surface, setSurface] = useState<{ host: HTMLElement; image: HTMLImageElement; size: ImageSize }>()
  const [history, setHistory] = useState<{ strokes: Stroke[]; count: number }>({ strokes: [], count: 0 })
  const [width, setWidth] = useState(3)
  const previewStrokeWidth = 1.4 + 4 * (width - 1) / (maxStrokeWidth - 1)
  const [drawing, setDrawing] = useState(false)
  const [rectangle, setRectangle] = useState<RectanglePreview>()

  useLayoutEffect(() => {
    const host = card.current?.querySelector<HTMLElement>('.canvas-image-placeholder')
    const image = host?.querySelector<HTMLImageElement>('.canvas-image-result')
    if (!host || !image) return
    function ready() {
      if (host && image?.naturalWidth && image.naturalHeight) {
        setSurface({ host, image, size: { width: image.naturalWidth, height: image.naturalHeight } })
        setError('')
      }
    }
    const failed = () => setError('图片加载失败，无法标注。')
    if (image.complete && !image.naturalWidth) failed()
    else ready()
    image.addEventListener('load', ready)
    image.addEventListener('error', failed)
    return () => {
      image.removeEventListener('load', ready)
      image.removeEventListener('error', failed)
    }
  }, [card, source])

  function redraw(context: CanvasRenderingContext2D) {
    context.clearRect(0, 0, context.canvas.width, context.canvas.height)
    for (let i = 0; i < history.count; i++) paint(context, history.strokes[i])
  }

  useLayoutEffect(() => {
    const context = layer.current?.getContext('2d')
    if (context) redraw(context)
  }, [history, surface])

  function changeHistory(delta: number) {
    if (drag.current || pending.current) return
    setHistory((previous) => {
      const count = previous.count + delta
      return count >= 0 && count <= previous.strokes.length ? { ...previous, count } : previous
    })
  }

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || drag.current || pending.current || (tool === '橡皮擦' && !history.count)) return
    const canvas = event.currentTarget
    const context = canvas.getContext('2d')
    if (!context) return
    event.preventDefault()
    canvas.closest<HTMLElement>('.canvas')?.focus({ preventScroll: true })
    const coordinates = imageCoordinates(canvas)
    const stroke = { tool, color, width: width / coordinates.scale, points: [coordinates.point(event.clientX, event.clientY)] }
    drag.current = { pointerId: event.pointerId, stroke }
    canvas.setPointerCapture(event.pointerId)
    setDrawing(true)
    setError('')
    if (tool !== '矩形') paint(context, stroke)
  }

  function extend(event: PointerEvent<HTMLCanvasElement>) {
    const active = drag.current
    if (active?.pointerId !== event.pointerId) return
    const context = event.currentTarget.getContext('2d')
    if (!context) return
    const { point } = imageCoordinates(event.currentTarget)
    const stroke = active.stroke
    if (stroke.tool === '矩形') {
      const first = stroke.points[0]
      const last = point(event.clientX, event.clientY)
      stroke.points[1] = last
      // Moving the outline does not require replaying the other marks on a full-resolution image.
      setRectangle({ x: Math.min(first.x, last.x), y: Math.min(first.y, last.y),
        width: Math.abs(last.x - first.x), height: Math.abs(last.y - first.y), stroke: stroke.color, strokeWidth: stroke.width })
      return
    }
    const start = stroke.points.length - 1
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? []
    for (const sample of [...samples, event]) {
      const next = point(sample.clientX, sample.clientY)
      const last = stroke.points.at(-1)!
      if (next.x !== last.x || next.y !== last.y) stroke.points.push(next)
    }
    if (stroke.points.length > start + 1) paint(context, stroke, start)
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const active = drag.current
    if (active?.pointerId !== event.pointerId) return
    if (event.type === 'pointerup') extend(event)
    drag.current = null
    setDrawing(false)
    setRectangle(undefined)
    const canvas = event.currentTarget
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    const { stroke } = active
    const [first, last] = stroke.points
    if (event.type === 'pointerup' && (stroke.tool !== '矩形' || last && (first.x !== last.x || first.y !== last.y))) {
      setHistory(({ strokes, count }) => ({ strokes: [...strokes.slice(0, count), stroke], count: count + 1 }))
    } else {
      const context = canvas.getContext('2d')
      if (context) redraw(context)
    }
  }

  function save() {
    const canvas = layer.current
    if (!surface || !canvas || drag.current || !history.count) return
    void saveImage((signal) => renderEditedPng(source, surface.image, signal, (context, base) => {
      if (base.naturalWidth !== canvas.width || base.naturalHeight !== canvas.height) throw new Error('原图尺寸已变更。')
      context.drawImage(base, 0, 0)
      context.drawImage(canvas, 0, 0)
    }))
  }

  return <div className="canvas-annotation-options">
    {surface && createPortal(<><canvas ref={layer} className="canvas-annotation-layer" aria-label="图片标注区域"
      width={surface.size.width} height={surface.size.height} onPointerDown={begin} onPointerMove={extend}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
      {rectangle && <svg className="canvas-annotation-preview" aria-hidden="true" preserveAspectRatio="xMidYMid slice"
        viewBox={`0 0 ${surface.size.width} ${surface.size.height}`}><rect {...rectangle} fill="none" strokeLinejoin="round" /></svg>}
    </>, surface.host)}
    <span className="canvas-annotation-divider" aria-hidden="true" />
    <div className="canvas-annotation-stroke">
      {colorControl}
      <svg width="12" height="22" viewBox="-3.3 -2.25 12 22" fill="none" aria-hidden="true">
        <path d="M3.22 .75C7.58 4.24 .75 8.14 .75 12.63c0 1.83 1.1 2.85 2.5 4.12"
          stroke="#f2f2f2" strokeWidth={previewStrokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <input className="canvas-editor-range" type="range" aria-label="描边粗细" min="1" max={maxStrokeWidth} value={width} onChange={(event) => setWidth(event.target.valueAsNumber)} />
    </div>
    <ImageEditActions canUndo={!drawing && history.count > 0} canRedo={!drawing && history.count < history.strokes.length}
      canSave={!drawing && history.count > 0} saving={saving} onHistory={changeHistory} onSave={save} />
    {error && <div className="canvas-download-notice" role="alert">{error}</div>}
  </div>
}
