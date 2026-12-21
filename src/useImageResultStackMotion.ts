import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { reduceMotion } from './CanvasZoom'

interface Pose {
  x: number
  y: number
  angle: number
  scaleX: number
  scaleY: number
}

interface Frame {
  pose: Pose
  opacity: number
}

interface Track {
  frames: Frame[]
  movement: Animation
  picture?: Animation
}

const frameCount = 40
const flat: Pose = { x: 0, y: 0, angle: 0, scaleX: 1, scaleY: 1 }

function smooth(time: number) {
  const t = Math.max(0, Math.min(1, time))
  return t * t * (3 - 2 * t)
}

function spring(t: number) {
  return 1 - Math.exp(-5.8 * t) * (Math.cos(8 * t) + (5.8 / 8) * Math.sin(8 * t))
}

function mix(from: number, to: number, progress: number) {
  return from + (to - from) * progress
}

function mixPose(from: Pose, to: Pose, progress: number): Pose {
  return {
    x: mix(from.x, to.x, progress),
    y: mix(from.y, to.y, progress),
    angle: mix(from.angle, to.angle, progress),
    scaleX: mix(from.scaleX, to.scaleX, progress),
    scaleY: mix(from.scaleY, to.scaleY, progress),
  }
}

function currentFrame({ movement, frames }: Track): Frame {
  const frame = (movement.effect?.getComputedTiming().progress ?? 0) * frameCount
  const index = Math.min(Math.floor(frame), frameCount - 1)
  const progress = frame - index
  return {
    pose: mixPose(frames[index].pose, frames[index + 1].pose, progress),
    opacity: mix(frames[index].opacity, frames[index + 1].opacity, progress),
  }
}

function stackedPose(stack: HTMLElement, index: number, offset: number): Pose {
  const style = getComputedStyle(stack, index === 1 ? '::before' : '::after')
  return {
    ...flat,
    x: parseFloat(style.getPropertyValue('--stack-x')) - offset,
    y: parseFloat(style.getPropertyValue('--stack-y')),
    angle: parseFloat(style.getPropertyValue('--stack-angle')),
  }
}

function animateCard(element: HTMLElement, picture: HTMLElement | null, from: Frame, end: Frame,
  opening: boolean, reversing: boolean, index: number, tileCount: number, width: number): Track {
  const strength = Math.min(1, width / 260)
  const frames = Array.from({ length: frameCount + 1 }, (_, step) => {
    const t = step / frameCount
    const bump = Math.sin(Math.PI * t) ** 2
    const progress = opening && index > 0 && !reversing ? spring(t) + (1 - spring(1)) * smooth(t) : smooth(t)
    const pose = mixPose(from.pose, end.pose, progress)
    if (!reversing && index === 0) {
      const press = Math.sin(2 * Math.PI * t) * bump
      pose.x -= 6 * strength * press
      pose.y += 3 * strength * press
      pose.scaleX += .04 * press
      pose.scaleY -= .10 * press
    } else if (!reversing) {
      pose.x -= 9 * strength * bump * (1 - t)
      pose.y -= 5 * strength * bump
      pose.angle += 3 * bump
      pose.scaleY -= .045 * bump
    }
    const opacity = mix(from.opacity, end.opacity, opening ? smooth(t * 2.8) : smooth((t - .54) / .46))
    return { pose, opacity }
  })
  const timing: KeyframeAnimationOptions = {
    duration: reversing ? 420 : index === 0 ? 440 : opening ? 620 + index * 15 : 430,
    delay: reversing || index === 0 ? 0 : opening ? (index - 1) * 18 : (tileCount - index) * 13,
    fill: 'both',
  }
  return {
    frames,
    movement: element.animate(frames.map(({ pose }) => ({
      transform: `translate3d(${pose.x}px, ${pose.y}px, 0) rotate(${pose.angle}deg) scale(${pose.scaleX}, ${pose.scaleY})`,
    })), timing),
    picture: picture?.animate(frames.map(({ opacity }) => ({ opacity })), timing),
  }
}

function cancelTracks(tracks: Track[]) {
  tracks.forEach(({ movement, picture }) => {
    movement.cancel()
    picture?.cancel()
  })
}

export function useImageResultStackMotion(
  gallery: RefObject<HTMLDivElement | null>, stack: RefObject<HTMLSpanElement | null>,
  expanded: boolean, available: boolean, onClose: () => void,
) {
  const [moving, setMoving] = useState(false)
  const wasExpanded = useRef(false)
  const running = useRef<{ tracks: Track[]; finished: boolean }>(undefined)

  const settle = useEffectEvent((open: boolean) => {
    if (running.current) running.current.finished = true
    setMoving(false)
    if (!open) onClose()
  })

  useLayoutEffect(() => {
    if (!available) {
      if (running.current) cancelTracks(running.current.tracks)
      running.current = undefined
      wasExpanded.current = false
      settle(false)
      return
    }
    if (wasExpanded.current === expanded) return
    wasExpanded.current = expanded

    const strip = gallery.current?.querySelector<HTMLElement>('.canvas-result-strip')
    const main = gallery.current?.parentElement?.querySelector<HTMLElement>(':scope > .canvas-image-placeholder')
    const backing = stack.current
    if (!strip || !main?.animate || !backing || reduceMotion()) {
      settle(expanded)
      return
    }

    const previous = running.current
    const from = previous?.tracks.map(currentFrame)
    if (previous) cancelTracks(previous.tracks)
    const tiles = Array.from(strip.querySelectorAll<HTMLElement>(':scope > .canvas-result-tile'))
    const stripStyle = getComputedStyle(strip)
    const coveringWidth = parseFloat(getComputedStyle(main).width)
    const firstOffset = parseFloat(stripStyle.left)
    const stride = coveringWidth + parseFloat(stripStyle.columnGap)
    const reversing = Boolean(previous && !previous.finished)
    const tracks = [main, ...tiles].map((element, index) => {
      const offset = firstOffset + (index - 1) * stride
      const closed = index ? { pose: stackedPose(backing, index, offset), opacity: 0 } : { pose: flat, opacity: 1 }
      const open = { pose: flat, opacity: 1 }
      return animateCard(element, element.querySelector<HTMLElement>('.canvas-result-pictures'),
        from?.[index] ?? (expanded ? closed : open), expanded ? open : closed,
        expanded, reversing, index, tiles.length, coveringWidth)
    })
    const run = { tracks, finished: false }
    running.current = run
    setMoving(true)
    const animations = tracks.flatMap(({ movement, picture }) => picture ? [movement, picture] : [movement])
    void Promise.all(animations.map((animation) => animation.finished)).then(() => {
      if (running.current === run) settle(expanded)
    }, () => {})
  }, [available, expanded, gallery, stack])

  useLayoutEffect(() => {
    if (moving) {
      const preference = matchMedia('(prefers-reduced-motion: reduce)')
      const settleIfReduced = () => {
        if (preference.matches) settle(wasExpanded.current)
      }
      preference.addEventListener('change', settleIfReduced)
      return () => preference.removeEventListener('change', settleIfReduced)
    }
    // Keep the last pose until React has removed the closing gallery and restored the stack.
    if (running.current?.finished) {
      cancelTracks(running.current.tracks)
      running.current = undefined
    }
  }, [moving])

  useLayoutEffect(() => () => {
    if (running.current) cancelTracks(running.current.tracks)
    running.current = undefined
    wasExpanded.current = false
  }, [])

  return moving
}
