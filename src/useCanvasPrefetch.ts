import { useEffect, useRef } from 'react'
import { cardBounds, boundsOverlap } from './CanvasMarquee'
import { previewEdge } from './canvasPreview'
import { requestPreview } from './canvasPreviewQueue'
import type { CanvasWindow } from './canvasWindow'
import type { ImageCardLayout } from './imageCardGeometry'
import { displayedImageResult } from './projects'
import type { ImageSize } from './projects'

// Warm the next rows without mounting cards, creating object URLs or reading
// history. Estimate the level at which each picture would first enter the view.
export function prefetchCandidates(nodes: ImageCardLayout[], area: CanvasWindow, minScale: number) {
  const { inner, scale, pixelRatio } = area
  const halfWidth = (inner.right - inner.left) / 2
  const halfHeight = (inner.bottom - inner.top) / 2
  const reach = Math.min(3, Math.max(1.8, scale / minScale + .2))
  const nearby: { blob: Blob; size: ImageSize; edge: number; distance: number }[] = []
  for (const node of nodes) {
    const bounds = cardBounds(node, 1 / scale)
    if (boundsOverlap(area, bounds)) continue
    const distance = 1 + Math.max(
      (inner.left - bounds.right) / halfWidth, (bounds.left - inner.right) / halfWidth,
      (inner.top - bounds.bottom) / halfHeight, (bounds.top - inner.bottom) / halfHeight)
    if (distance > reach) continue
    const result = displayedImageResult(node)
    if (!result?.size || typeof result.source === 'string') continue
    const pixels = Math.max(node.width, node.height) * Math.max(minScale, scale / distance) * pixelRatio
    const edge = previewEdge(result.size, pixels)
    if (edge && edge <= 384) nearby.push({ blob: result.source.blob, size: result.size, edge, distance })
  }
  // Bound speculative decoding by source pixels too, especially for 4K/8K.
  let remaining = 320 * 1024 * 1024
  const seen = new Set<Blob>()
  return nearby.sort((a, b) => a.distance - b.distance).filter(({ blob, size }) => {
    const cost = size.width * size.height
    if (seen.size >= 320 || seen.has(blob) || cost > remaining) return false
    remaining -= cost
    seen.add(blob)
    return true
  })
}

export function useCanvasPrefetch(nodes: ImageCardLayout[], area: CanvasWindow, minScale: number) {
  const pending = useRef<(() => void)[]>([])
  useEffect(() => () => {
    for (const stop of pending.current.splice(0)) stop()
  }, [nodes])

  useEffect(() => {
    if (!nodes.length) return
    let idle: number | undefined
    function warm() {
      // Leave the previous ring in the low-priority queue during a fast zoom.
      // Visible cards can adopt those jobs as they enter the next window.
      for (const stop of pending.current.splice(0)) stop()
      if (document.hidden) return
      for (const { blob, size, edge } of prefetchCandidates(nodes, area, minScale)) {
        const stop = requestPreview(blob, size, edge, 4, () => {})
        if (stop) pending.current.push(stop)
      }
    }
    const delay = window.setTimeout(() => {
      if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(warm, { timeout: 200 })
      else warm()
    }, pending.current.length ? 120 : 40)
    return () => {
      clearTimeout(delay)
      if (idle !== undefined) cancelIdleCallback(idle)
    }
  }, [nodes, area, minScale])
}
