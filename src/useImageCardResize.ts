import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { reduceMotion } from './CanvasZoom'
import { imageNodeDimensions } from './imageCardGeometry'
import type { ImageCardLayout, ImageCardSize } from './imageCardGeometry'
import type { ImageNode } from './projects'
import { clamp } from './ui'
import { imageBatchTransitionDuration } from './useImageBatchTransition'

const resizeDuration = 280

interface CardResize {
  from: ImageCardSize
  to: ImageCardSize
  startedAt: number
  batch: boolean
}

const sameSize = (left: ImageCardSize, right: ImageCardSize) =>
  left.width === right.width && left.height === right.height

export function useImageCardResize(nodes: ImageNode[], switchingBatch?: string) {
  const targets = useMemo(() => new Map(nodes.map((node) => [node.id, imageNodeDimensions(node)])), [nodes])
  const lastTargets = useRef(targets)
  const motions = useRef(new Map<string, CardResize>())
  const frame = useRef<number>(undefined)
  const [sizes, setSizes] = useState(() => new Map<string, ImageCardSize>())
  // Reuse unchanged layouts when a single card moves or animates.
  const layouts = useRef(new WeakMap<ImageNode, ImageCardLayout>())
  const cards = useMemo<ImageCardLayout[]>(() => nodes.map((node) => {
    const size = sizes.get(node.id) ?? targets.get(node.id)!
    const previous = layouts.current.get(node)
    return previous && sameSize(previous, size) ? previous : { ...node, ...size }
  }), [nodes, sizes, targets])
  useLayoutEffect(() => {
    nodes.forEach((node, index) => layouts.current.set(node, cards[index]))
  }, [nodes, cards])

  useLayoutEffect(() => () => {
    if (frame.current !== undefined) {
      cancelAnimationFrame(frame.current)
      frame.current = undefined
    }
  }, [])

  const animate = useCallback(function tick(now: number) {
    frame.current = undefined
    const visible = new Map<string, ImageCardSize>()
    for (const [id, { from, to, startedAt, batch }] of motions.current) {
      const duration = batch ? imageBatchTransitionDuration : resizeDuration
      const progress = clamp((now - startedAt) / duration, 0, 1)
      if (progress === 1) {
        motions.current.delete(id)
        continue
      }
      const remaining = batch ? 1 - progress ** 2 * (3 - 2 * progress) : (1 - progress) ** 3
      visible.set(id, {
        width: to.width + (from.width - to.width) * remaining,
        height: to.height + (from.height - to.height) * remaining,
      })
    }
    setSizes(visible)
    if (motions.current.size) frame.current = requestAnimationFrame(tick)
  }, [])

  useLayoutEffect(() => {
    const before = lastTargets.current
    if (before === targets) return
    lastTargets.current = targets
    const next = new Map(sizes)
    let changed = false
    for (const id of sizes.keys()) {
      if (targets.has(id)) continue
      motions.current.delete(id)
      next.delete(id)
      changed = true
    }
    for (const [id, to] of targets) {
      const previous = before.get(id)
      if (!previous || sameSize(previous, to)) continue
      const from = sizes.get(id) ?? previous
      if (reduceMotion() || sameSize(from, to)) {
        motions.current.delete(id)
        changed = next.delete(id) || changed
        continue
      }
      motions.current.set(id, { from, to, startedAt: performance.now(), batch: id === switchingBatch })
      next.set(id, from)
      changed = true
    }
    if (changed) setSizes(next)
    if (motions.current.size && frame.current === undefined) frame.current = requestAnimationFrame(animate)
  }, [targets, sizes, animate, switchingBatch])

  return cards
}
