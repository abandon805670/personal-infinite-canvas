import type { CanvasPoint, ImageSize } from './projects'
import type { CanvasBounds } from './CanvasMarquee'

type Screen = ImageSize & { pixelRatio: number }
export type CanvasWindow = CanvasBounds & {
  inner: CanvasBounds
  scale: number
  pixelRatio: number
}

// All geometry here is in node coordinates. Keep a margin for labels, ports and
// previews, and move the window only after consuming part of that margin.
export function canvasWindow(center: CanvasPoint, scale: number, screen: Screen, previous?: CanvasWindow): CanvasWindow {
  const { width, height, pixelRatio } = screen
  const halfWidth = width / (2 * scale)
  const halfHeight = height / (2 * scale)
  const inner = { left: center.x - halfWidth, top: center.y - halfHeight,
    right: center.x + halfWidth, bottom: center.y + halfHeight }
  const safety = 100 / scale
  if (previous && previous.pixelRatio === pixelRatio &&
    scale >= previous.scale * .77 && scale <= previous.scale * 1.22 &&
    inner.left - safety >= previous.left && inner.right + safety <= previous.right &&
    inner.top - safety >= previous.top && inner.bottom + safety <= previous.bottom) return previous
  // At overview scale a quarter-screen buffer can contain more cards than the
  // view itself. Keep a smaller live margin and prefetch beyond it as bytes.
  const dx = Math.max(168, Math.min(440, width * .25, 320 * scale)) / scale
  const dy = Math.max(144, Math.min(360, height * .3, 240 * scale)) / scale
  return { left: inner.left - dx, right: inner.right + dx, top: inner.top - dy, bottom: inner.bottom + dy,
    inner, scale, pixelRatio }
}

// Three stable priorities keep the soonest-to-enter rows ahead of the outer
// prefetch ring without producing a new prop on every pixel of movement.
export function previewPriority(area: CanvasWindow, bounds: CanvasBounds) {
  const { inner, scale } = area
  const distance = Math.max(inner.left - bounds.right, bounds.left - inner.right,
    inner.top - bounds.bottom, bounds.top - inner.bottom)
  return distance <= 0 ? 0 : distance * scale <= 110 ? 1 : 2
}

// Include the full control hull of backward cubic curves (reach <= 176, lift <= 28).
// A wire can cross the view even if neither of its cards does.
export function wireInWindow(from: CanvasPoint, to: CanvasPoint, bounds: CanvasBounds) {
  const pad = from.x > to.x ? 176 : 0
  return Math.min(from.x, to.x) - pad <= bounds.right && Math.max(from.x, to.x) + pad >= bounds.left &&
    Math.min(from.y, to.y) - (pad ? 28 : 0) <= bounds.bottom && Math.max(from.y, to.y) >= bounds.top
}
