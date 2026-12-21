import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import type { CanvasPoint } from './projects'
import { clamp } from './ui'

type Tile = { key: string; element: HTMLElement; center: number }
type Drag = {
  pointerId: number
  handle: HTMLSpanElement
  tiles: Tile[]
  start: number
  step: number
  origin: CanvasPoint
  grip: CanvasPoint
  point: CanvasPoint
  active: boolean
  frame?: number
}
type Preview = { key: string; start: number; target: number; step: number; point: CanvasPoint }

function previewAt(drag: Drag, strip: HTMLDivElement): Preview {
  const source = drag.tiles[drag.start]
  const x = drag.point.x - drag.grip.x
  const y = drag.point.y - drag.grip.y
  const center = x - strip.getBoundingClientRect().left + strip.scrollLeft + source.element.offsetWidth / 2
  const target = drag.tiles.filter((tile) => tile !== source && center > tile.center).length
  return { key: source.key, start: drag.start, target, step: drag.step, point: { x, y } }
}

export function referenceOffset(index: number, preview?: Preview) {
  if (preview && index > preview.start && index <= preview.target) return -preview.step
  if (preview && index >= preview.target && index < preview.start) return preview.step
  return 0
}

export function useReferenceDrag(keys: string[], onMove: (key: string, target: string) => void, onLift: () => void) {
  const strip = useRef<HTMLDivElement>(null)
  const session = useRef<Drag>(null)
  const landing = useRef<Map<HTMLElement, CanvasPoint>>(null)
  const [preview, setPreview] = useState<Preview>()

  useLayoutEffect(() => {
    const drag = session.current
    if (drag && (drag.tiles.length !== keys.length || drag.tiles.some((tile, index) => tile.key !== keys[index]))) finish()
    if (preview || !landing.current) return
    const before = landing.current
    landing.current = null
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const [tile, point] of before) {
      if (!strip.current?.contains(tile)) continue
      const bounds = tile.getBoundingClientRect()
      const x = point.x - bounds.left
      const y = point.y - bounds.top
      if (Math.abs(x) < .5 && Math.abs(y) < .5) continue
      tile.animate([
        { transform: `translate3d(${x}px, ${y}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ], { duration: 180, easing: 'cubic-bezier(.22, .72, .29, 1)' })
    }
  })

  function start(event: PointerEvent<HTMLSpanElement>, key: string) {
    if (event.button !== 0 || session.current || event.pointerType === 'touch') return
    const list = strip.current
    if (!list || keys.length < 2) return
    const bounds = list.getBoundingClientRect()
    const tiles = [...list.querySelectorAll<HTMLElement>(':scope > [data-reference-key]')].map((element) => {
      element.getAnimations().forEach((animation) => animation.cancel())
      const rect = element.getBoundingClientRect()
      return { element, key: element.dataset.referenceKey!, center: rect.left + rect.width / 2 - bounds.left + list.scrollLeft }
    })
    const index = tiles.findIndex((tile) => tile.key === key)
    if (index < 0) return
    const rect = tiles[index].element.getBoundingClientRect()
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const point = { x: event.clientX, y: event.clientY }
    session.current = {
      pointerId: event.pointerId, handle, tiles, start: index,
      step: rect.width + (Number.parseFloat(getComputedStyle(list).columnGap) || 0),
      origin: point, point, grip: { x: point.x - rect.left, y: point.y - rect.top }, active: false,
    }
  }

  function scrollWithPointer(drag: Drag, list: HTMLDivElement) {
    if (session.current !== drag) return
    const bounds = list.getBoundingClientRect()
    const edge = Math.min(38, bounds.width / 3)
    const x = drag.point.x
    const distance = x < bounds.left + edge ? x - bounds.left - edge : Math.max(0, x - bounds.right + edge)
    if (distance) {
      const previous = list.scrollLeft
      list.scrollLeft += clamp(distance * .28, -14, 14)
      if (list.scrollLeft !== previous) setPreview(previewAt(drag, list))
    }
    drag.frame = requestAnimationFrame(() => scrollWithPointer(drag, list))
  }

  function move(event: PointerEvent<HTMLSpanElement>) {
    const drag = session.current
    const list = strip.current
    if (!drag || drag.pointerId !== event.pointerId || !list) return
    drag.point = { x: event.clientX, y: event.clientY }
    if (!drag.active) {
      if (Math.hypot(drag.point.x - drag.origin.x, drag.point.y - drag.origin.y) < 5) return
      drag.active = true
      onLift()
    }
    setPreview(previewAt(drag, list))
    if (drag.frame === undefined && list.scrollWidth > list.clientWidth) {
      drag.frame = requestAnimationFrame(() => scrollWithPointer(drag, list))
    }
  }

  function finish(event?: PointerEvent<HTMLSpanElement>, commit = false) {
    const drag = session.current
    if (!drag || (event && drag.pointerId !== event.pointerId)) return
    session.current = null
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId)
    const list = strip.current
    if (!drag.active || !list) return
    if (commit && event) drag.point = { x: event.clientX, y: event.clientY }
    const result = previewAt(drag, list)
    landing.current = new Map(drag.tiles.map(({ element }, index) => {
      const bounds = element.getBoundingClientRect()
      return [element, index === drag.start ? result.point : { x: bounds.left, y: bounds.top }]
    }))
    setPreview(undefined)
    if (commit && result.start !== result.target) onMove(result.key, drag.tiles[result.target].key)
  }

  useEffect(() => {
    const cancel = () => finish()
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !session.current?.active) return
      event.preventDefault()
      event.stopPropagation()
      finish()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    document.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      document.removeEventListener('keydown', escape, true)
      const drag = session.current
      if (drag?.frame !== undefined) cancelAnimationFrame(drag.frame)
    }
  }, [])

  return { strip, preview, start, move, finish }
}
