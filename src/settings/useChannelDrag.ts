import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'

type Point = { x: number; y: number }
type Row = { id: string; element: HTMLElement; top: number; height: number }

interface Drag {
  handle: HTMLButtonElement
  pointerId: number
  rows: Row[]
  start: number
  gap: number
  origin: Point
  point: Point
  frame?: number
}

interface DragPreview {
  id: string
  start: number
  target: number
  movement: Point
  shift: number
  slotTop: number
  height: number
}

function previewAt(drag: Drag, bounds: DOMRect): DragPreview {
  const source = drag.rows[drag.start]
  const movement = {
    x: drag.point.x - bounds.left - drag.origin.x,
    y: drag.point.y - bounds.top - drag.origin.y,
  }
  const center = source.top + movement.y + source.height / 2
  const target = drag.rows.filter((row) => row !== source && center > row.top + row.height / 2).length
  const destination = drag.rows[target]

  return {
    id: source.id,
    start: drag.start,
    target,
    movement,
    shift: source.height + drag.gap,
    slotTop: target > drag.start ? destination.top + destination.height - source.height : destination.top,
    height: source.height,
  }
}

export function channelOffset(index: number, preview: DragPreview | null): Point | undefined {
  if (!preview) return
  const { start, target, shift, movement } = preview
  if (index === start) return movement
  if (index > start && index <= target) return { x: 0, y: -shift }
  if (index >= target && index < start) return { x: 0, y: shift }
}

export function useChannelDrag(onMove: (id: string, target: string) => void) {
  const list = useRef<HTMLDivElement>(null)
  const session = useRef<Drag>(null)
  const landingPositions = useRef<Map<HTMLElement, DOMRect>>(null)
  const [preview, setPreview] = useState<DragPreview | null>(null)

  useLayoutEffect(() => {
    if (preview || !landingPositions.current) return
    const previous = landingPositions.current
    landingPositions.current = null
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const [element, before] of previous) {
      if (!list.current?.contains(element)) continue
      const after = element.getBoundingClientRect()
      const x = before.left - after.left
      const y = before.top - after.top
      if (Math.abs(x) < .5 && Math.abs(y) < .5) continue
      element.animate([
        { transform: `translate3d(${x}px, ${y}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ], { duration: 190, easing: 'cubic-bezier(.22, .72, .29, 1)' })
    }
  })

  function scrollWithPointer(drag: Drag, element: HTMLDivElement) {
    if (session.current !== drag) return
    const scroll = element.closest<HTMLElement>('.setting-scroll')
    if (scroll) {
      const bounds = scroll.getBoundingClientRect()
      const edge = Math.min(56, bounds.height / 3)
      const y = drag.point.y
      let distance = 0
      if (y < bounds.top + edge) distance = y - bounds.top - edge
      else if (y > bounds.bottom - edge) distance = y - bounds.bottom + edge

      if (distance) {
        const previous = scroll.scrollTop
        scroll.scrollTop += Math.max(-16, Math.min(16, distance * .32))
        if (scroll.scrollTop !== previous) setPreview(previewAt(drag, element.getBoundingClientRect()))
      }
    }
    drag.frame = requestAnimationFrame(() => scrollWithPointer(drag, element))
  }

  function start(event: PointerEvent<HTMLButtonElement>, id: string) {
    const element = list.current
    if (event.button !== 0 || !element || session.current) return
    const bounds = element.getBoundingClientRect()
    const rows = [...element.querySelectorAll<HTMLElement>(':scope > [data-channel-id]')].map((row) => {
      row.getAnimations().forEach((animation) => animation.cancel())
      const rect = row.getBoundingClientRect()
      return { id: row.dataset.channelId!, element: row, top: rect.top - bounds.top, height: rect.height }
    })
    const index = rows.findIndex((row) => row.id === id)
    if (index < 0) return
    const handle = event.currentTarget
    event.preventDefault()
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    const drag: Drag = {
      handle,
      pointerId: event.pointerId,
      rows,
      start: index,
      gap: Number.parseFloat(getComputedStyle(element).rowGap) || 0,
      origin: { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      point: { x: event.clientX, y: event.clientY },
    }
    session.current = drag
    setPreview(previewAt(drag, bounds))
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = session.current
    const element = list.current
    if (!drag || drag.pointerId !== event.pointerId || !element) return
    drag.point = { x: event.clientX, y: event.clientY }
    setPreview(previewAt(drag, element.getBoundingClientRect()))
    if (drag.frame === undefined) drag.frame = requestAnimationFrame(() => scrollWithPointer(drag, element))
  }

  function finish(event?: PointerEvent<HTMLButtonElement>, commit = false) {
    const drag = session.current
    if (!drag || (event && drag.pointerId !== event.pointerId)) return
    session.current = null
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId)

    landingPositions.current = new Map(drag.rows.map(({ element }) => [element, element.getBoundingClientRect()]))
    setPreview(null)
    if (event && commit && list.current) {
      drag.point = { x: event.clientX, y: event.clientY }
      const result = previewAt(drag, list.current.getBoundingClientRect())
      if (result.target !== result.start) onMove(result.id, drag.rows[result.target].id)
    }
  }

  useEffect(() => {
    const cancel = () => finish()
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      const drag = session.current
      if (drag?.frame !== undefined) cancelAnimationFrame(drag.frame)
    }
  }, [])

  return { list, preview, start, move, finish }
}
