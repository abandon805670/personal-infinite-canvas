import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { icons } from './icons'
import type { IconName } from './icons'
import { px } from '../ui'

function positionHighlight(marker: HTMLElement | null, button: HTMLElement | null) {
  if (!marker) return
  if (!button?.offsetWidth || !button.offsetHeight) {
    marker.removeAttribute('data-positioned')
    marker.removeAttribute('data-sliding')
    return
  }
  marker.toggleAttribute('data-sliding', marker.hasAttribute('data-positioned'))
  marker.style.transform = `translate(${px(button.offsetLeft)}, ${px(button.offsetTop)})`
  marker.style.width = px(button.offsetWidth)
  marker.style.height = px(button.offsetHeight)
  marker.setAttribute('data-positioned', '')
}

export function useSlidingHighlights<Container extends HTMLElement = HTMLDivElement, Marker extends HTMLElement = HTMLSpanElement>(
  activeSelector: string, hoverSelector?: string, visible = true,
) {
  const container = useRef<Container>(null)
  const activeMarker = useRef<Marker>(null)
  const hoverMarker = useRef<Marker>(null)

  function align() {
    const list = container.current
    if (!list) return
    positionHighlight(activeMarker.current, list.querySelector<HTMLElement>(activeSelector))
    if (hoverSelector) positionHighlight(hoverMarker.current, list.querySelector<HTMLElement>(hoverSelector))
  }

  useLayoutEffect(align)
  useLayoutEffect(() => {
    const list = container.current
    if (!visible || !list) return
    const observer = new ResizeObserver(align)
    observer.observe(list)
    list.querySelectorAll('button').forEach((button) => observer.observe(button))
    return () => observer.disconnect()
  }, [activeSelector, hoverSelector, visible])

  return { container, activeMarker, hoverMarker }
}

export function Icon({ name }: { name: IconName }) {
  return <img className="setting-icon" src={icons[name]} alt="" aria-hidden="true" draggable={false} />
}

export function Modal({ id, open, onClose, className, children }: {
  id: string; open: boolean; onClose: () => void; className: string; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (open && element && !element.open) element.showModal()
    return () => { if (element?.open) element.close() }
  }, [open])

  return <dialog ref={dialog} id={id} className={'setting-dialog ' + className} aria-labelledby={id + '-title'}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose()
    }}>
    {children}
  </dialog>
}

export function Close({ onClose, icon = 'close', label = '关闭设置' }: { onClose: () => void; icon?: IconName; label?: string }) {
  return <button type="button" className="setting-close setting-icon-button" aria-label={label} onClick={onClose}><Icon name={icon} /></button>
}

export function Switch({ checked, label, onChange }: { checked: boolean; label: string; onChange: (value: boolean) => void }) {
  return <button type="button" className="setting-switch" role="switch" aria-label={label} aria-checked={checked}
    onClick={() => onChange(!checked)}><span /></button>
}

export function Segments<T extends string>({ label, value, options, onChange, className }: {
  label: string; value: T; options: readonly T[]; onChange: (value: T) => void; className?: string
}) {
  const [hovered, setHovered] = useState<T | null>(null)
  const { container, activeMarker, hoverMarker } = useSlidingHighlights('[aria-pressed="true"]', 'button[data-hovered]')

  return <div ref={container} className={className ? 'setting-segments ' + className : 'setting-segments'} role="group" aria-label={label}
    onPointerLeave={() => setHovered(null)} onPointerCancel={() => setHovered(null)}>
    <span ref={activeMarker} className="setting-highlight setting-segment-selection" aria-hidden="true" />
    <span ref={hoverMarker} className="setting-highlight setting-segment-hover" aria-hidden="true"
      data-on-selection={hovered === value ? '' : undefined} />
    {options.map((option) => <button type="button" key={option} aria-pressed={value === option} data-hovered={hovered === option ? '' : undefined}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') setHovered(option) }}
      onClick={() => onChange(option)}>{option}</button>)}
  </div>
}

export function SectionTitle({ children, description, action }: { children: ReactNode; description?: string; action?: ReactNode }) {
  return <div className="setting-section-title">
    <div><h3>{children}</h3>{description && <p>{description}</p>}</div>{action}
  </div>
}

export function Field({ label, children, note }: { label: ReactNode; children: ReactNode; note?: string }) {
  return <label className="setting-field"><span>{label}</span>{children}{note && <small>{note}</small>}</label>
}

export function Badge({ children, bordered = false }: { children: ReactNode; bordered?: boolean }) {
  return <span className={'setting-badge' + (bordered ? ' is-bordered' : '')}>{children}</span>
}

export interface Choice {
  value: string
  label?: string
  badge?: string
  icon?: IconName
}

export function Select({ label, value, options, onChange, placeholder = '选择模型', icon, menuTitle, arrow = 'down', disabled = false }: {
  label: string; value: string; options: readonly (string | Choice)[]; onChange: (value: string) => void
  placeholder?: string; icon?: IconName; menuTitle?: boolean; arrow?: IconName; disabled?: boolean
}) {
  const id = useId()
  const wrapper = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [active, setActive] = useState(0)
  const [upward, setUpward] = useState(false)
  const pointerActive = useRef(false)
  const choices = options.map((item) => typeof item === 'string' ? { value: item } : item)
  const selectedIndex = choices.findIndex((option) => option.value === value)
  const selected = choices[selectedIndex]
  const leading = selected?.icon ?? icon
  const { container: list, activeMarker } = useSlidingHighlights('.is-active', undefined, expanded)

  useEffect(() => {
    if (!expanded) return
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setExpanded(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [expanded])

  function open() {
    const bounds = trigger.current!.getBoundingClientRect()
    const scroll = trigger.current?.closest('.setting-scroll')?.getBoundingClientRect()
    const bottom = scroll?.bottom ?? innerHeight
    const top = scroll?.top ?? 0
    const needed = Math.min(235, choices.length * 40 + (menuTitle ? 36 : 10))
    setUpward(bottom - bounds.bottom < needed && bounds.top - top > bottom - bounds.bottom)
    pointerActive.current = false
    setActive(Math.max(0, selectedIndex))
    setExpanded(true)
  }

  function choose(option: Choice) {
    onChange(option.value)
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return <div className="setting-select" ref={wrapper} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false)
  }}>
    <button ref={trigger} type="button" className="setting-select-trigger" role="combobox" aria-label={label} aria-expanded={expanded && !disabled} disabled={disabled}
      aria-controls={id} aria-activedescendant={expanded ? id + '-' + active : undefined}
      title={selected?.badge ? `${selected.label ?? selected.value} · ${selected.badge}` : undefined}
      onClick={() => expanded ? setExpanded(false) : open()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.preventDefault()
          event.stopPropagation()
          setExpanded(false)
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault()
          if (!expanded) open()
          else if (choices.length) {
            pointerActive.current = false
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
              : (active + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
            setActive(next)
            document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' })
          }
        } else if (expanded && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          if (choices[active]) choose(choices[active])
        }
      }}>
      {leading && <Icon name={expanded && leading === 'sparkle' ? 'dropdownSparkle' : leading} />}
      <span className={selected ? undefined : 'setting-placeholder'}>{selected?.label ?? selected?.value ?? placeholder}</span>
      {selected?.badge && <Badge>{selected.badge}</Badge>}
      <Icon name={expanded ? 'up' : arrow} />
    </button>
    {expanded && !disabled && <div ref={list} className={'setting-options' + (upward ? ' is-upward' : '')} id={id} role="listbox" aria-label={label}
      onPointerLeave={() => {
        if (!pointerActive.current) return
        pointerActive.current = false
        setActive(Math.max(0, selectedIndex))
      }}>
      <span ref={activeMarker} className="setting-highlight setting-option-highlight" aria-hidden="true" />
      {menuTitle && <p aria-hidden="true">{label}</p>}
      {choices.map((option, index) => <button className={index === active ? 'is-active' : undefined} type="button" role="option" tabIndex={-1}
        aria-selected={value === option.value} id={id + '-' + index} key={option.value}
        title={option.badge ? `${option.label ?? option.value} · ${option.badge}` : undefined}
        onPointerMove={(event) => {
          if (event.pointerType === 'touch') return
          pointerActive.current = true
          setActive(index)
        }} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
        {option.icon && <Icon name={option.icon === 'sparkle' ? 'dropdownOption' : option.icon} />}
        <span>{option.label ?? option.value}</span>
        {option.badge && <Badge>{option.badge}</Badge>}
        {value === option.value && <Icon name="selected" />}
      </button>)}
    </div>}
  </div>
}
