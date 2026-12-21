import { imageCardBodyOffsetY } from './imageCardGeometry'
import type { CanvasPoint, ImageSize } from './projects'
import selectionPort from './assets/image-card/selection-port.svg'
import trashIcon from './settings/icons/trash.svg'
import { px } from './ui'
import type { CustomStyle } from './ui'

export type CanvasBounds = { left: number; top: number; right: number; bottom: number }

export function boundsBetween(start: CanvasPoint, end: CanvasPoint): CanvasBounds {
  return {
    left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y),
  }
}

export function cardBounds({ x, y, width, height }: CanvasPoint & ImageSize, labelScale = 1): CanvasBounds {
  const bottom = y + imageCardBodyOffsetY + height / 2
  return {
    left: x - width / 2, top: bottom - height - imageCardBodyOffsetY * 2 * labelScale,
    right: x + width / 2, bottom,
  }
}

export function boundsOverlap(a: CanvasBounds, b: CanvasBounds) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

export function selectionFrame(cards: CanvasBounds[]): CanvasBounds | undefined {
  const [first, ...rest] = cards
  if (!first) return
  const bounds = { ...first }
  for (const card of rest) {
    bounds.left = Math.min(bounds.left, card.left)
    bounds.top = Math.min(bounds.top, card.top)
    bounds.right = Math.max(bounds.right, card.right)
    bounds.bottom = Math.max(bounds.bottom, card.bottom)
  }
  const inset = 8
  return { left: bounds.left - inset, top: bounds.top - inset, right: bounds.right + inset, bottom: bounds.bottom + inset }
}

function boundsStyle({ left, top, right, bottom }: CanvasBounds) {
  return { left: px(left), top: px(top), width: px(right - left), height: px(bottom - top) }
}

export function Marquee({ bounds }: { bounds: CanvasBounds }) {
  return <div className="canvas-marquee" style={boundsStyle(bounds)} aria-hidden="true" />
}

export function CanvasSelectionFrame({ bounds, uiScale, count, canConnect, portStyle, onDelete }: {
  bounds: CanvasBounds
  uiScale: number
  count: number
  canConnect: boolean
  portStyle?: CustomStyle
  onDelete: () => void
}) {
  const style: CustomStyle = { ...boundsStyle(bounds), '--canvas-ui-scale': uiScale }
  return <div className="canvas-selection-frame" style={style} role="group" aria-label={`已框选 ${count} 张卡片`}>
    <button className="canvas-selection-delete" type="button" aria-label="删除框选的卡片" title="删除框选的卡片"
      aria-keyshortcuts="Backspace Delete" onClick={onDelete}>
      <img src={trashIcon} width="16" height="16" alt="" />
    </button>
    {canConnect && <button className="canvas-selection-port" type="button" tabIndex={-1} aria-label="连接框选卡片到下游" style={portStyle}>
      <img src={selectionPort} width="16" height="16" alt="" draggable={false} />
    </button>}
  </div>
}
