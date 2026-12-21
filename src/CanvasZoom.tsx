import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { clamp, px } from './ui'
import type { CustomStyle } from './ui'

export const MIN_ZOOM = 15
export const MAX_ZOOM = 200
const zoomRange = MAX_ZOOM - MIN_ZOOM
const keySteps: Record<string, number> = {
  ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10,
}
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export function CanvasZoom({ zoom, visible, onZoom, onDragChange }: {
  zoom: number; visible: boolean
  onZoom: (zoom: number) => void; onDragChange: (pressed: boolean) => void
}) {
  const [pressed, setPressed] = useState(false)
  const control = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const track = useRef<HTMLSpanElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const currentDigits = useRef<HTMLSpanElement>(null)
  const drag = useRef<{ pointerId: number; offset: number }>(null)
  const previousZoom = useRef(zoom)
  const percent = Math.round(zoom)
  const sliderPercent = clamp(percent, MIN_ZOOM, MAX_ZOOM)
  const zoomPosition = (sliderPercent - MIN_ZOOM) / zoomRange
  const value = String(percent)
  const sliderValueText = percent === sliderPercent ? `${value}%` : `滑块 ${sliderPercent}%，当前画布 ${value}%`
  const characters = value.padStart(3, ' ')

  useLayoutEffect(() => {
    const previous = Math.round(previousZoom.current)
    previousZoom.current = zoom
    if (previous === percent) return
    const direction = Math.sign(percent - previous)
    const priorCharacters = String(previous).padStart(characters.length, ' ').slice(-characters.length)
    const digits = currentDigits.current?.querySelectorAll<HTMLElement>('.zoom-digit')
    digits?.forEach((slot, index) => {
      const animations = slot.getAnimations({ subtree: true })
      if (!control.current?.classList.contains('is-value-visible') || reduceMotion() || slot.hidden || priorCharacters[index] === ' ') {
        animations.forEach((animation) => animation.cancel())
        return
      }
      if (priorCharacters[index] === characters[index] || animations.some((animation) => animation.playState === 'running')) return
      const [outgoing, incoming] = slot.children
      outgoing.textContent = priorCharacters[index]
      const timing = { duration: 110, easing: 'cubic-bezier(.23, .72, .26, 1)' }
      outgoing.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${-direction * 100}%)`, opacity: 1 }], timing)
      incoming.animate([{ transform: `translateY(${direction * 100}%)` }, { transform: 'translateY(0)' }], timing)
    })
  }, [characters, percent, zoom])

  useEffect(() => {
    const onBlur = () => release()
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [onDragChange])

  function release() {
    const pointerId = drag.current?.pointerId
    if (pointerId === undefined) return
    drag.current = null
    if (input.current?.hasPointerCapture(pointerId)) input.current.releasePointerCapture(pointerId)
    setPressed(false)
    onDragChange(false)
    control.current?.style.removeProperty('--zoom-pull')
    control.current?.style.removeProperty('--zoom-stretch')
  }

  function move(event: PointerEvent<HTMLInputElement>) {
    if (event.pointerId !== drag.current?.pointerId) return
    const bounds = track.current!.getBoundingClientRect()
    const travel = event.clientX - drag.current.offset - bounds.left
    const position = clamp(travel, 0, bounds.width)
    onZoom(MIN_ZOOM + Math.round(zoomRange * position / bounds.width))

    const overshoot = reduceMotion() ? 0 : travel - position
    const pull = 11 * overshoot / (32 + Math.abs(overshoot))
    control.current?.style.setProperty('--zoom-pull', px(pull))
    control.current?.style.setProperty('--zoom-stretch', String(1 + Math.abs(pull) / 44))
  }

  function start(event: PointerEvent<HTMLInputElement>) {
    if (event.button !== 0 || drag.current) return
    event.preventDefault()
    const bounds = track.current!.getBoundingClientRect()
    const center = bounds.left + bounds.width * zoomPosition
    const offset = event.clientX - center
    drag.current = { pointerId: event.pointerId, offset: Math.abs(offset) <= thumb.current!.offsetWidth / 2 ? offset : 0 }
    input.current?.focus({ preventScroll: true })
    input.current?.setPointerCapture(event.pointerId)
    setPressed(true)
    onDragChange(true)
    move(event)
  }

  function finish(event: PointerEvent<HTMLInputElement>) {
    if (event.pointerId !== drag.current?.pointerId) return
    if (event.type === 'pointerup') move(event)
    release()
  }

  const style: CustomStyle = { '--zoom-position': zoomPosition, '--zoom-digit-count': value.length }

  const className = ['canvas-zoom', visible && 'is-value-visible', pressed && 'is-pressed'].filter(Boolean).join(' ')

  return <div ref={control} className={className} style={style}>
    <span ref={track} className="canvas-zoom-track" aria-hidden="true"><span ref={thumb} className="canvas-zoom-thumb" /></span>
    <input ref={input} type="range" id="canvas-zoom" min={MIN_ZOOM} max={MAX_ZOOM} step={1} value={sliderPercent} aria-label="放大/缩小画布" aria-valuetext={sliderValueText}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onChange={(event) => onZoom(event.currentTarget.valueAsNumber)}
      onKeyDown={(event) => {
        const step = keySteps[event.key]
        if (!step) return
        event.preventDefault()
        onZoom(clamp(sliderPercent + step, MIN_ZOOM, MAX_ZOOM))
      }} />
    <span ref={currentDigits} className="canvas-zoom-value" aria-hidden="true">
      {[...characters].map((digit, index) => <span className="zoom-digit" key={index} hidden={digit === ' '}>
        <span className="zoom-digit-old" /><span>{digit}</span>
      </span>)}
      <span>%</span>
    </span>
  </div>
}
