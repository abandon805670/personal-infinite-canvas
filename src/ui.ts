import { useRef } from 'react'
import type { CSSProperties, FocusEvent, PointerEvent } from 'react'

export type CustomStyle = CSSProperties & Record<`--${string}`, string | number>
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
export const px = (value: number) => `${value}px`

// The tooltip follows either a pointer or keyboard focus without re-rendering the workbench.
export function useUtilityHints(selector: string, update: (group: HTMLElement, control: HTMLElement) => void) {
  const active = useRef<HTMLElement>(null)

  function show(group: HTMLElement, control: HTMLElement) {
    const wasVisible = group.classList.contains('is-hint-visible')
    if (wasVisible && active.current === control) return
    group.classList.toggle('is-sliding', wasVisible)
    active.current = control
    update(group, control)
    group.classList.add('is-hint-visible')
  }

  return {
    onPointerOver(event: PointerEvent<HTMLElement>) {
      const control = (event.target as Element).closest<HTMLElement>(selector)
      if (control && event.pointerType !== 'touch') show(event.currentTarget, control)
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      const group = event.currentTarget
      const control = group.querySelector(':focus-visible')?.closest<HTMLElement>(selector)
      if (control) show(group, control)
      else group.classList.remove('is-hint-visible')
    },
    onFocus(event: FocusEvent<HTMLElement>) {
      const control = event.target.closest<HTMLElement>(selector)
      if (control && event.target.matches(':focus-visible')) show(event.currentTarget, control)
    },
    onBlur(event: FocusEvent<HTMLElement>) {
      const group = event.currentTarget
      if (!group.contains(event.relatedTarget) && !group.matches(':hover')) group.classList.remove('is-hint-visible')
    },
  }
}
