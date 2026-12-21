import { useLayoutEffect, useRef } from 'react'
import { Segments } from './settings/controls'

interface ParameterProps {
  field: string
  label: string
  value: string
  options: readonly string[]
  onChange: (value: string) => void
}

export function CanvasParameterSegments({ field, ...props }: ParameterProps) {
  const strip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; left: number } | null>(null)
  const moved = useRef(false)
  const scroll = field === 'ratio' || props.options.length >= 5

  useLayoutEffect(() => {
    const row = strip.current
    if (!row || !scroll) return
    const selected = row.querySelector<HTMLElement>('button[aria-pressed="true"]')
    if (!selected) return
    // Reveal off-screen saved choices without moving the panel or canvas.
    const left = selected.offsetLeft
    const right = left + selected.offsetWidth
    if (left < row.scrollLeft) row.scrollLeft = left
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth
  }, [scroll, props.value])

  useLayoutEffect(() => {
    const row = strip.current
    if (!row || !scroll) return
    function wheel(event: WheelEvent) {
      // Keep native horizontal trackpad gestures, and convert a vertical wheel only while the row can move.
      if (!row || event.metaKey || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1
      const before = row.scrollLeft
      row.scrollLeft += event.deltaY * unit
      if (row.scrollLeft !== before) event.preventDefault()
    }
    row.addEventListener('wheel', wheel, { passive: false })
    return () => row.removeEventListener('wheel', wheel)
  }, [scroll])

  return <div ref={strip} className="canvas-param-scroll" data-scroll={scroll ? field : undefined}
    onPointerDown={event => {
      moved.current = false
      const row = event.currentTarget
      if (!scroll || event.button !== 0 || event.pointerType !== 'mouse' || row.scrollWidth <= row.clientWidth) return
      // Capture on the original button so a normal press still clicks it.
      if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, x: event.clientX, left: row.scrollLeft }
    }}
    onPointerMove={event => {
      const start = drag.current
      if (!start || start.id !== event.pointerId) return
      const dx = event.clientX - start.x
      if (!moved.current && Math.abs(dx) < 4) return
      moved.current = true
      event.currentTarget.dataset.dragging = ''
      event.currentTarget.scrollLeft = start.left - dx
    }}
    onLostPointerCapture={event => {
      if (drag.current?.id !== event.pointerId) return
      drag.current = null
      delete event.currentTarget.dataset.dragging
    }}
    onClickCapture={event => {
      if (moved.current && event.detail !== 0) {
        event.preventDefault()
        event.stopPropagation()
      }
    }}>
    <Segments<string> className="canvas-param-segments" {...props} />
  </div>
}
