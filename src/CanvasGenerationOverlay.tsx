import { useLayoutEffect, useRef, useState } from 'react'
import { reduceMotion } from './CanvasZoom'

const starPositions = [
  [6, 13], [18, 4], [30, 11], [45, 4], [59, 8], [71, 11], [88, 6],
  [10, 32], [26, 25], [36, 16], [46, 27], [63, 18], [79, 33], [97, 30],
  [5, 42], [22, 38], [35, 45], [50, 36], [58, 43], [70, 35], [87, 39],
  [12, 56], [24, 52], [37, 53], [46, 60], [63, 52], [74, 59], [93, 54],
  [6, 67], [21, 72], [34, 66], [54, 72], [68, 66], [81, 75], [92, 69],
  [10, 93], [23, 85], [37, 96], [47, 93], [61, 88], [78, 91], [94, 83],
] as const

const stars = starPositions.map(([x, y], index) => ({
  left: `${x}%`,
  top: `${y}%`,
  animationDelay: `${-(index * 170 % 2000)}ms`,
}))

type OverlayPhase = 'covered' | 'revealing' | 'hidden'

export function CanvasGenerationOverlay({ generating }: { generating: boolean }) {
  const overlay = useRef<HTMLSpanElement>(null)
  const [phase, setPhase] = useState<OverlayPhase>(generating ? 'covered' : 'hidden')

  useLayoutEffect(() => {
    if (generating) {
      setPhase('covered')
      return
    }
    if (phase !== 'covered') return

    const image = overlay.current?.parentElement?.querySelector<HTMLImageElement>('.canvas-image-result')
    if (!image || reduceMotion()) {
      setPhase('hidden')
      return
    }

    // A preview may not have a URL yet when a generation finishes.
    let active = true
    const hide = () => { if (active) setPhase('hidden') }
    const reveal = () => {
      void image.decode().then(() => { if (active) setPhase('revealing') }, hide)
    }
    const timeout = window.setTimeout(hide, 15_000)
    if (image.src) reveal()
    else {
      image.addEventListener('load', reveal, { once: true })
      image.addEventListener('error', hide, { once: true })
    }
    return () => {
      active = false
      image.removeEventListener('load', reveal)
      image.removeEventListener('error', hide)
      window.clearTimeout(timeout)
    }
  }, [generating, phase])

  if (!generating && phase === 'hidden') return null

  const revealing = !generating && phase === 'revealing'
  return <span ref={overlay} className="canvas-generation-glass" aria-hidden="true" data-revealing={revealing || undefined}
    onAnimationEnd={(event) => {
      if (revealing && event.target === event.currentTarget) setPhase('hidden')
    }}>
    <span className="canvas-generation-stars">
      {stars.map((style, index) => <span className="canvas-generation-star" key={index} style={style} />)}
    </span>
  </span>
}
