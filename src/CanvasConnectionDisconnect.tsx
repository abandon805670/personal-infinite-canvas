import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { CanvasConnection, CanvasPoint, CanvasViewport } from './projects'
import disconnectIcon from './assets/disconnect.svg'

const dwellMs = 1000
type Hover = CanvasPoint & { path: SVGPathElement }

function isConnectionHit(target: EventTarget | null | undefined): target is SVGPathElement {
  return target instanceof SVGPathElement && target.classList.contains('canvas-connection-hit')
}

export function useCanvasConnectionDisconnect(canvas: RefObject<HTMLElement | null>,
  connections: CanvasConnection[] | undefined, viewport: CanvasViewport, enabled: boolean,
  onDisconnect: (connection: CanvasConnection) => void) {
  const button = useRef<HTMLButtonElement>(null)
  const refreshHit = useRef<() => void>(undefined)
  const [hover, setHover] = useState<Hover>()

  useLayoutEffect(() => {
    const surface = canvas.current
    if (!surface) return
    let timer: number | undefined
    let pointer: CanvasPoint | undefined
    let candidate: SVGPathElement | undefined

    function clearCandidate() {
      window.clearTimeout(timer)
      timer = undefined
      candidate = undefined
      setHover(undefined)
    }
    function dismiss() {
      pointer = undefined
      clearCandidate()
    }
    function wireAt(point: CanvasPoint) {
      let front: SVGPathElement | undefined
      for (const element of document.elementsFromPoint(point.x, point.y)) {
        if (button.current?.contains(element)) continue
        if (!isConnectionHit(element)) break
        // At a crossing, keep following the current wire while it is still under the pointer.
        if (element === candidate) return element
        front ??= element
      }
      return front
    }
    const positionButton = (path: SVGPathElement, point: CanvasPoint) => {
      const bounds = surface.getBoundingClientRect()
      const x = point.x - bounds.left
      const y = point.y - bounds.top
      if (button.current) {
        button.current.style.left = `${x}px`
        button.current.style.top = `${y}px`
      } else {
        setHover({ path, x, y })
      }
    }
    const trackTarget = (target?: EventTarget | null) => {
      if (!pointer) return
      const overButton = target instanceof Node && button.current?.contains(target)
      if (target && !overButton && !isConnectionHit(target)) {
        if (candidate) clearCandidate()
        return
      }
      const path = isConnectionHit(target) && (!candidate || candidate === target) ? target : wireAt(pointer)
      if (!path) {
        if (candidate && !overButton) clearCandidate()
        return
      }
      if (candidate === path) {
        if (timer === undefined) positionButton(path, pointer)
        return
      }
      clearCandidate()
      candidate = path
      timer = window.setTimeout(() => {
        timer = undefined
        if (!pointer || wireAt(pointer) !== path) {
          clearCandidate()
          return
        }
        positionButton(path, pointer)
      }, dwellMs)
    }
    function track(event: PointerEvent) {
      if (event.pointerType === 'touch' || event.buttons) {
        dismiss()
        return
      }
      pointer = { x: event.clientX, y: event.clientY }
      trackTarget(event.target)
    }
    function press(event: PointerEvent) {
      if (!(event.target instanceof Node && button.current?.contains(event.target))) dismiss()
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') dismiss()
    }
    refreshHit.current = () => trackTarget()
    surface.addEventListener('pointerover', track)
    surface.addEventListener('pointermove', track)
    surface.addEventListener('pointerleave', dismiss)
    surface.addEventListener('pointercancel', dismiss)
    surface.addEventListener('pointerdown', press)
    surface.addEventListener('wheel', dismiss, { passive: true })
    window.addEventListener('blur', dismiss)
    window.addEventListener('keydown', escape)
    return () => {
      window.clearTimeout(timer)
      refreshHit.current = undefined
      surface.removeEventListener('pointerover', track)
      surface.removeEventListener('pointermove', track)
      surface.removeEventListener('pointerleave', dismiss)
      surface.removeEventListener('pointercancel', dismiss)
      surface.removeEventListener('pointerdown', press)
      surface.removeEventListener('wheel', dismiss)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', escape)
    }
  }, [canvas])

  useLayoutEffect(() => {
    refreshHit.current?.()
  }, [connections, enabled, viewport.x, viewport.y, viewport.zoom])

  if (!enabled || !hover) return null
  return <button ref={button} type="button" className="canvas-disconnect" aria-label="断开连接线"
    style={{ left: hover.x, top: hover.y }} onClick={() => {
      const { source, target } = hover.path.dataset
      setHover(undefined)
      if (hover.path.isConnected && source && target) onDisconnect({ sourceId: source, targetId: target })
      canvas.current?.focus({ preventScroll: true })
    }}>
    <img src={disconnectIcon} alt="" draggable={false} />
  </button>
}
