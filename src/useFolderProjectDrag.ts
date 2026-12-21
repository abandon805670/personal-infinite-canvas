import { useLayoutEffect, useRef } from 'react'
import type { MouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { CanvasPoint, CanvasProject, ViewMode } from './projects'
import { px } from './ui'

const threshold = 6
const dropDuration = 200
const returnDuration = 240
const folderReturnDuration = 200
const liftedScale = 1.025

type DropTarget = { kind: 'root'; element: HTMLDivElement; zone: HTMLSpanElement }
  | { kind: 'folder'; element: HTMLElement; cover: HTMLElement; id: string }

type Drag = {
  project: CanvasProject
  pointerId: number
  handle: Element
  tile: HTMLElement
  card: HTMLElement
  origin: CanvasPoint
  grip: CanvasPoint
  point: CanvasPoint
  reducedMotion: boolean
  active: boolean
  settling?: boolean
  animation?: Animation
  target?: DropTarget
  accepted?: boolean
}

type MoveProject = (project: CanvasProject, folderId?: string) => boolean
type Reflow = { tiles: Map<HTMLElement, DOMRect>; slot: DOMRect; radius: string }

const pointerPoint = (event: Pick<PointerEvent, 'clientX' | 'clientY'>): CanvasPoint => ({ x: event.clientX, y: event.clientY })
const center = (rect: DOMRect): CanvasPoint => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
const position = (x: number, y: number, scale = 1) => `translate3d(${px(x)}, ${px(y)}, 0) scale(${scale})`

function insideZone({ left, top, right, bottom, width, height }: DOMRect, point: CanvasPoint) {
  return width > 0 && height > 0 && point.x >= left && point.x <= right && point.y >= top && point.y <= bottom
}

function clearHighlight(target?: DropTarget) {
  if (target?.kind === 'root') delete target.element.dataset.dropState
  if (target?.kind === 'folder') {
    delete target.element.dataset.folderDrop
    delete target.element.dataset.dropFrom
    target.element.style.removeProperty('--folder-insertion-art')
  }
}

function highlight(drag: Drag, target: DropTarget | undefined) {
  if (target?.element === drag.target?.element) return
  clearHighlight(drag.target)
  drag.target = target
  if (!target) return
  if (target.kind === 'folder') {
    const middle = center(target.element.getBoundingClientRect())
    target.element.dataset.dropFrom = drag.point.x <= middle.x ? 'left' : 'right'
    target.element.dataset.folderDrop = 'ready'
    return
  }
  const heading = target.element
  const middle = center(target.zone.getBoundingClientRect())
  const angle = Math.atan2(drag.point.y - middle.y, drag.point.x - middle.x)
  heading.style.setProperty('--drop-angle', `${angle}rad`)
  heading.style.setProperty('--drop-offset-x', px(7 * Math.cos(angle)))
  heading.style.setProperty('--drop-offset-y', px(7 * Math.sin(angle)))
  heading.dataset.dropState = 'ready'
}

function animateCard(drag: Drag, frames: Keyframe[], duration: number, after: () => void,
  easing = 'cubic-bezier(.22, .78, .26, 1)') {
  drag.animation?.cancel()
  drag.animation = drag.card.animate(frames, { duration, easing, fill: 'forwards' })
  drag.animation.onfinish = after
}

function slideIntoFolder(drag: Drag, target: Extract<DropTarget, { kind: 'folder' }>, done: () => void) {
  const cover = target.cover.getBoundingClientRect()
  const { offsetWidth: width, offsetHeight: height } = drag.card
  const scale = Math.min(cover.width * .52 / width, cover.height * .41 / height)
  const mouthX = cover.left + cover.width * .59
  const mouthY = cover.top + cover.height * .526
  const atMouth = position(mouthX - width * scale / 2, mouthY - height * scale, scale)
  const insideScale = scale * .92
  const inside = position(mouthX - width * insideScale / 2, mouthY + cover.height * .035, insideScale)
  const thumbnail = drag.card.querySelector<HTMLImageElement>('.canvas-thumbnail')?.currentSrc

  animateCard(drag, [{ transform: drag.card.style.transform }, { transform: atMouth }], 120, () => {
    if (thumbnail) target.element.style.setProperty('--folder-insertion-art', 'url(' + JSON.stringify(thumbnail) + ')')
    target.element.dataset.folderDrop = 'inserting'
    animateCard(drag, [
      { transform: atMouth, opacity: 1, easing: 'cubic-bezier(.3, .15, .42, .92)' },
      { transform: position(mouthX - width * scale / 2, mouthY - height * scale * .27, scale),
        opacity: .94, offset: .58, easing: 'ease-out' },
      { transform: inside, opacity: 0 },
    ], 190, () => {
      target.element.dataset.folderDrop = 'closing'
      const hidden = { transform: inside, opacity: 0 }
      animateCard(drag, [hidden, hidden], 140, done)
    }, 'linear')
  })
}

export function useFolderProjectDrag(enabled: boolean, folderId: string | undefined, view: ViewMode, onMove: MoveProject) {
  const heading = useRef<HTMLDivElement>(null)
  const zone = useRef<HTMLSpanElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const closingSlot = useRef<HTMLSpanElement>(null)
  const session = useRef<Drag>(null)
  const suppressClick = useRef<HTMLElement>(null)
  const moveProject = useRef(onMove)
  const beforeReflow = useRef<Reflow>(null)
  const shifting = useRef(new Map<HTMLElement, Animation>())
  const committedCard = useRef<HTMLElement>(null)

  useLayoutEffect(() => { moveProject.current = onMove }, [onMove])

  function complete(drag: Drag) {
    if (session.current !== drag) return
    const destination = drag.accepted && drag.target?.kind === 'folder' ? drag.target.id : undefined
    if (destination && !drag.reducedMotion) {
      beforeReflow.current = {
        tiles: new Map(Array.from(grid.current?.querySelectorAll<HTMLElement>(':scope > .tile') ?? [])
          .filter((tile) => tile !== drag.tile)
          .map((tile) => [tile, tile.getBoundingClientRect()])),
        slot: drag.tile.getBoundingClientRect(),
        radius: drag.tile.style.getPropertyValue('--folder-drag-radius'),
      }
    }
    session.current = null
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId)
    drag.animation?.cancel()
    if (drag.active) {
      drag.card.style.removeProperty('transform')
      delete drag.tile.dataset.folderDrag
      drag.tile.style.removeProperty('--folder-drag-width')
      drag.tile.style.removeProperty('--folder-drag-height')
      drag.tile.style.removeProperty('--folder-drag-radius')
      clearHighlight(drag.target)
    }
    if (!drag.accepted || !drag.target) return
    if (moveProject.current(drag.project, destination)) {
      drag.card.style.visibility = 'hidden'
      committedCard.current = drag.card
    } else beforeReflow.current = null
  }

  useLayoutEffect(() => {
    committedCard.current?.style.removeProperty('visibility')
    committedCard.current = null
    const previous = beforeReflow.current
    if (!previous) return
    beforeReflow.current = null
    const outline = closingSlot.current
    if (outline) {
      outline.getAnimations().forEach((animation) => animation.cancel())
      const { left, top, width, height } = previous.slot
      Object.assign(outline.style, { left: px(left), top: px(top), width: px(width), height: px(height), borderRadius: previous.radius })
      outline.animate(
        [{ opacity: 1, scale: 1 }, { opacity: 0, scale: .97 }],
        { duration: 145, easing: 'ease-out' },
      )
    }
    for (const [tile, before] of previous.tiles) {
      shifting.current.get(tile)?.cancel()
      shifting.current.delete(tile)
      if (!grid.current?.contains(tile)) continue
      const after = tile.getBoundingClientRect()
      const x = before.left - after.left
      const y = before.top - after.top
      if (Math.abs(x) < .5 && Math.abs(y) < .5) continue
      const animation = tile.animate([{ transform: position(x, y) }, { transform: 'none' }],
        { duration: 250, easing: 'cubic-bezier(.23, .72, .26, 1)' })
      shifting.current.set(tile, animation)
      animation.onfinish = () => { if (shifting.current.get(tile) === animation) shifting.current.delete(tile) }
    }
  })

  function targetAt(drag: Drag, point: CanvasPoint): DropTarget | undefined {
    if (folderId) {
      if (heading.current && zone.current && insideZone(zone.current.getBoundingClientRect(), point)) {
        return { kind: 'root', element: heading.current, zone: zone.current }
      }
      return
    }
    const element = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-folder-destination]')
    if (!element || !grid.current?.contains(element) || !insideZone(element.getBoundingClientRect(), point)) return
    const id = element.dataset.folderDestination
    const cover = element.querySelector<HTMLElement>('.folder-cover')
    if (id && id !== drag.project.folder && cover) return { kind: 'folder', element, cover, id }
  }

  function start(event: ReactPointerEvent<HTMLDivElement>, project: CanvasProject) {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || session.current ||
        !enabled || project.folder !== folderId) return
    const handle = event.target
    if (!(handle instanceof Element) || handle.closest('input, textarea, select, a, button:not(.tile-open)')) return
    const card = event.currentTarget
    const tile = card.closest<HTMLElement>('.tile')
    if (!tile) return
    const origin = pointerPoint(event)
    const bounds = card.getBoundingClientRect()
    session.current = {
      pointerId: event.pointerId, handle, project, tile, card,
      origin, point: origin, grip: { x: origin.x - bounds.left, y: origin.y - bounds.top }, active: false,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }
  }

  function follow(drag: Drag, point: CanvasPoint) {
    if (!drag.active) {
      if (Math.hypot(point.x - drag.origin.x, point.y - drag.origin.y) <= threshold) return
      shifting.current.forEach((animation) => animation.cancel())
      shifting.current.clear()
      const bounds = drag.card.getBoundingClientRect()
      drag.tile.style.setProperty('--folder-drag-width', px(bounds.width))
      drag.tile.style.setProperty('--folder-drag-height', px(bounds.height))
      drag.tile.style.setProperty('--folder-drag-radius', getComputedStyle(drag.card).borderRadius)
      drag.tile.dataset.folderDrag = 'moving'
      drag.active = true
      suppressClick.current = drag.tile
    }
    const scale = drag.reducedMotion ? 1 : liftedScale
    highlight(drag, targetAt(drag, point))
    drag.card.style.transform = position(point.x - drag.grip.x * scale, point.y - drag.grip.y * scale, scale)
    drag.point = point
  }

  function move(event: PointerEvent) {
    const drag = session.current
    if (!drag || drag.settling || drag.pointerId !== event.pointerId) return
    const wasActive = drag.active
    follow(drag, pointerPoint(event))
    if (!drag.active) return
    if (!wasActive) drag.handle.setPointerCapture(drag.pointerId)
    if (event.cancelable) event.preventDefault()
  }

  function finish(event?: PointerEvent, released = false) {
    const drag = session.current
    if (!drag || drag.settling || (event && drag.pointerId !== event.pointerId)) return
    if (event && released) follow(drag, pointerPoint(event))
    if (!drag.active) {
      complete(drag)
      return
    }

    drag.settling = true
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId)
    const target = released && drag.target ? drag.target : undefined
    const done = () => complete(drag)
    drag.accepted = Boolean(target)
    if (drag.reducedMotion) {
      done()
      return
    }
    if (target?.kind === 'folder') {
      drag.tile.dataset.folderDrag = 'landing'
      slideIntoFolder(drag, target, done)
      return
    }

    const first = { transform: drag.card.style.transform, opacity: 1 }
    if (target?.kind === 'root') {
      drag.tile.dataset.folderDrag = 'accepted'
      target.element.dataset.dropState = 'accepted'
      const title = target.element.querySelector('h1')
      const destination = center((title ?? target.zone).getBoundingClientRect())
      const scale = .16
      const transform = position(destination.x - drag.card.offsetWidth * scale / 2,
        destination.y - drag.card.offsetHeight * scale / 2, scale)
      animateCard(drag, [first, { transform, opacity: 0 }], dropDuration, done)
      return
    }

    clearHighlight(drag.target)
    const origin = drag.tile.getBoundingClientRect()
    animateCard(drag, [
      first,
      { transform: position(origin.left, origin.top, .985), opacity: 1, offset: .8 },
      { transform: position(origin.left, origin.top), opacity: 1 },
    ], folderId ? returnDuration : folderReturnDuration, done)
  }

  useLayoutEffect(() => {
    if (!enabled) return
    const cancel = () => {
      const drag = session.current
      if (drag) complete(drag)
      closingSlot.current?.getAnimations().forEach((animation) => animation.cancel())
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !session.current?.active || session.current.settling) return
      event.preventDefault()
      event.stopPropagation()
      finish()
    }
    const scroll = () => {
      const drag = session.current
      if (drag?.active && !drag.settling) highlight(drag, targetAt(drag, drag.point))
    }
    const release = (event: PointerEvent) => finish(event, true)
    const pointerCancel = (event: PointerEvent) => finish(event)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', pointerCancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    window.addEventListener('scroll', scroll, { passive: true })
    document.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', pointerCancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      window.removeEventListener('scroll', scroll)
      document.removeEventListener('keydown', escape, true)
      cancel()
      shifting.current.forEach((animation) => animation.cancel())
      shifting.current.clear()
    }
  }, [enabled, folderId, view])

  return {
    heading,
    zone,
    grid,
    closingSlot,
    start,
    projectsHandlers: {
      onPointerDownCapture: () => { suppressClick.current = null },
      onClickCapture: (event: MouseEvent) => {
        if (!event.detail || !suppressClick.current?.contains(event.target as Node)) return
        event.preventDefault()
        event.stopPropagation()
        suppressClick.current = null
      },
    },
  }
}
