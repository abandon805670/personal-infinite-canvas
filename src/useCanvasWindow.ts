import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { CanvasPoint } from './projects'
import { canvasWindow } from './canvasWindow'
import type { CanvasWindow } from './canvasWindow'

const measure = () => ({ width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio || 1 })

export function useCanvasWindow(surface: RefObject<HTMLElement | null>, center: CanvasPoint, scale: number) {
  const [screen, setScreen] = useState(measure)
  const last = useRef<CanvasWindow>(undefined)
  useLayoutEffect(() => {
    const element = surface.current
    if (!element) return
    function resize() {
      if (!element) return
      const width = element.clientWidth, height = element.clientHeight, pixelRatio = window.devicePixelRatio || 1
      if (width && height) setScreen(old => old.width === width && old.height === height &&
        old.pixelRatio === pixelRatio ? old : { width, height, pixelRatio })
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    window.addEventListener('resize', resize)
    resize()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [surface])
  const area = canvasWindow(center, scale, screen, last.current)
  useLayoutEffect(() => { last.current = area }, [area])
  return area
}
