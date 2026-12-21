import { useRef } from 'react'
import type { KeyboardEvent, PointerEvent, RefObject } from 'react'
import type { ImageGridEdges } from './imageGrid'
import type { ImageSize } from './projects'
import { clamp } from './ui'

const axes = ['rows', 'columns'] as const
type Axis = typeof axes[number]

interface DividerDrag {
  pointerId: number
  x: number
  y: number
  indices: Partial<Record<Axis, number>>
  offsets: Record<Axis, number>
  axis?: Axis
}

export function ImageGridDividers({ grid, edges, sourceSize, disabled, onChange }: {
  grid: RefObject<HTMLDivElement | null>
  edges: ImageGridEdges
  sourceSize?: ImageSize
  disabled: boolean
  onChange: (axis: Axis, index: number, position: number) => void
}) {
  const drag = useRef<DividerDrag>(null)

  function pixelLength(axis: Axis) {
    const original = grid.current?.querySelector('img')
    return axis === 'rows' ? original?.naturalHeight || sourceSize?.height : original?.naturalWidth || sourceSize?.width
  }

  function moveEdge(axis: Axis, index: number, position: number) {
    const pixels = pixelLength(axis)
    if (!pixels || disabled) return
    const limits = edges[axis]
    const min = Math.round(limits[index - 1] * pixels) + 1
    const max = Math.round(limits[index + 1] * pixels) - 1
    if (min > max) return
    const pixel = clamp(Math.round(position * pixels), min, max)
    const equalPosition = index / (limits.length - 1)
    // Returning to the original crop pixel also restores the exact preview fraction.
    onChange(axis, index, pixel === Math.round(equalPosition * pixels) ? equalPosition : pixel / pixels)
  }

  function start(event: PointerEvent<HTMLDivElement>, axis: Axis, index: number) {
    const preview = grid.current
    if (!preview || disabled || event.button !== 0 || !event.isPrimary || drag.current) return
    const bounds = preview.getBoundingClientRect()
    const indices: DividerDrag['indices'] = { [axis]: index }
    // At a crossing either divider can be grabbed. The first movement chooses the axis.
    const other = axis === 'rows' ? 'columns' : 'rows'
    const crossing = document.elementsFromPoint(event.clientX, event.clientY).find(element =>
      element instanceof HTMLElement && element.parentElement === preview && element.dataset.gridAxis === other)
    if (crossing instanceof HTMLElement) indices[other] = Number(crossing.dataset.edgeIndex)
    drag.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY, indices,
      offsets: {
        rows: event.clientY - bounds.top - edges.rows[indices.rows ?? 0] * bounds.height,
        columns: event.clientX - bounds.left - edges.columns[indices.columns ?? 0] * bounds.width,
      },
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    const bounds = grid.current?.getBoundingClientRect()
    if (!active || active.pointerId !== event.pointerId || !bounds) return
    if (!active.axis) {
      const dx = Math.abs(event.clientX - active.x)
      const dy = Math.abs(event.clientY - active.y)
      if (Math.max(dx, dy) < 1) return
      const { rows, columns } = active.indices
      active.axis = rows !== undefined && (columns === undefined || dy > dx) ? 'rows' : 'columns'
    }
    const axis = active.axis
    const position = axis === 'rows'
      ? (event.clientY - bounds.top - active.offsets.rows) / bounds.height
      : (event.clientX - bounds.left - active.offsets.columns) / bounds.width
    moveEdge(axis, active.indices[axis]!, position)
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) drag.current = null
  }

  function nudge(event: KeyboardEvent<HTMLDivElement>, axis: Axis, index: number) {
    const negative = axis === 'rows' ? 'ArrowUp' : 'ArrowLeft'
    const positive = axis === 'rows' ? 'ArrowDown' : 'ArrowRight'
    const bounds = grid.current?.getBoundingClientRect()
    if (!bounds || disabled || (event.key !== negative && event.key !== positive)) return
    event.preventDefault()
    event.stopPropagation()
    const length = axis === 'rows' ? bounds.height : bounds.width
    const step = 1 / Math.min(length, pixelLength(axis) ?? length)
    moveEdge(axis, index, edges[axis][index] + (event.key === positive ? step : -step))
  }

  return axes.map(axis => edges[axis].slice(1, -1).map((edge, offset) => {
    const index = offset + 1
    const horizontal = axis === 'rows'
    // Keep both lines grabbable even when dragged to either side of a very narrow tile.
    const before = (edge - edges[axis][index - 1]) * 25
    const after = (edges[axis][index + 1] - edge) * 25
    const startInset = `calc(${edge * 100}% - min(4px, ${before}%))`
    const endInset = `calc(${(1 - edge) * 100}% - min(4px, ${after}%))`
    return <div key={axis + index} className="canvas-grid-divider" role="separator" tabIndex={disabled ? -1 : 0}
      data-grid-axis={axis} data-edge-index={index}
      style={horizontal ? { top: startInset, bottom: endInset } : { left: startInset, right: endInset }}
      aria-label={`第 ${index} 条${horizontal ? '横' : '竖'}向分切线`}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'} aria-disabled={disabled || undefined}
      aria-valuenow={Number((edge * 100).toFixed(2))}
      onPointerDown={event => start(event, axis, index)} onPointerMove={move}
      onPointerUp={event => { move(event); finish(event) }} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={event => nudge(event, axis, index)} />
  }))
}
