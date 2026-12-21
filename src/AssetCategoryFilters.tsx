import { useId, useLayoutEffect, useRef } from 'react'
import { dropOutline, reflectionSettleTime, restDrop, sampleDrops } from './assetCategoryMotion'
import type { AssetCategory } from './assetLibraryData'
import allIcon from './assets/asset-library/asset-library-all.svg'
import imageIcon from './assets/asset-library/asset-library-image.svg'
import promptIcon from './assets/asset-library/asset-library-prompt.svg'

const categories = [
  { value: 'all', label: '全部', icon: allIcon },
  { value: 'image', label: '图片', icon: imageIcon },
  { value: 'prompt', label: '提示词', icon: promptIcon },
] as const

const centerOf = (button: HTMLButtonElement) => button.offsetLeft + button.offsetWidth / 2

export function AssetCategoryFilters({ category, onCategory }: {
  category: AssetCategory
  onCategory: (category: AssetCategory) => void
}) {
  const id = useId()
  const group = useRef<HTMLDivElement>(null)
  const shape = useRef<SVGPathElement>(null)
  const reflection = useRef<SVGRadialGradientElement>(null)
  const departingReflection = useRef<SVGRadialGradientElement>(null)
  const departingGlint = useRef<SVGUseElement>(null)
  const visual = useRef<{ category: AssetCategory; drop: ReturnType<typeof restDrop> }>(undefined)

  useLayoutEffect(() => {
    const controls = group.current
    const path = shape.current
    const glint = reflection.current
    const oldGlint = departingReflection.current
    const oldLight = departingGlint.current
    if (!controls || !path || !glint || !oldGlint || !oldLight) return

    const buttons = Array.from(controls.querySelectorAll<HTMLButtonElement>('button[data-category]'))
    const destination = buttons.find((button) => button.dataset.category === category)
    if (!destination) return
    const previous = visual.current
    const origin = buttons.find((button) => button.dataset.category === previous?.category) ?? destination
    const start = centerOf(origin)
    const end = centerOf(destination)
    const width = controls.clientWidth
    const radius = destination.offsetHeight / 2 - 1
    const bridged = Math.abs(buttons.indexOf(destination) - buttons.indexOf(origin)) === 1
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let lit = controls.querySelector('[data-lit]')

    function light(button: HTMLButtonElement) {
      if (lit === button) return
      lit?.removeAttribute('data-lit')
      button.setAttribute('data-lit', '')
      lit = button
    }

    function settle() {
      if (!controls || !destination || !path || !glint || !oldLight) return
      cancelAnimationFrame(frame)
      const currentRadius = destination.offsetHeight / 2 - 1
      const center = centerOf(destination)
      const drop = restDrop(center, currentRadius)
      path.setAttribute('d', dropOutline(drop, currentRadius + 1))
      glint.setAttribute('cx', String(center))
      oldLight.setAttribute('opacity', '0')
      delete controls.dataset.moving
      light(destination)
      visual.current = { category, drop }
    }

    if (reducedMotion.matches || !previous) {
      settle()
    } else {
      const { category: previousCategory, drop: initial } = previous
      controls.dataset.moving = ''
      oldGlint.setAttribute('cx', String(initial.x))
      const beganAt = performance.now()
      const duration = start === end ? 70 : reflectionSettleTime

      function advance(now: number) {
        if (!destination || !path || !glint || !oldLight) return
        const elapsed = Math.max(0, now - beganAt)
        if (elapsed >= duration || reducedMotion.matches) {
          settle()
          return
        }
        const pose = sampleDrops(elapsed, start, end, radius, bridged, initial)
        path.setAttribute('d', pose.outline)
        glint.setAttribute('cx', String(pose.shine))
        oldLight.setAttribute('opacity', String(bridged || start === end ? 0 : Math.max(0, 1 - elapsed / 154)))
        light(pose.arrived ? destination : origin)
        visual.current = { category: pose.arrived ? category : previousCategory, drop: pose.dominant }
        frame = requestAnimationFrame(advance)
      }

      advance(beganAt)
    }

    const observer = new ResizeObserver(() => {
      if (controls.clientWidth !== width || centerOf(destination) !== end) settle()
    })
    observer.observe(controls)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [category])

  return <div ref={group} className="asset-library-categories" role="group" aria-label="资产分类">
    {categories.map(({ value, label, icon }) => <button type="button" key={value} data-category={value}
      aria-label={label} aria-pressed={category === value} title={label} onClick={() => onCategory(value)}>
      <img src={icon} width="48" height="48" alt="" />
    </button>)}
    <svg className="asset-library-category-liquid" aria-hidden="true" width="100%" height="100%">
      <defs>
        <path ref={shape} id={id + '-drop'} />
        <linearGradient id={id + '-glass'} x1="0" y1="0" x2=".23" y2="1">
          <stop stopColor="white" stopOpacity=".11" />
          <stop offset=".5" stopColor="#d9e5f8" stopOpacity=".13" />
          <stop offset="1" stopColor="#eef4ff" stopOpacity=".23" />
        </linearGradient>
        <radialGradient ref={reflection} id={id + '-reflection'} cy="13" r="25" gradientUnits="userSpaceOnUse">
          <stop stopColor="#f0f5ff" stopOpacity=".29" />
          <stop offset="1" stopColor="#f0f5ff" stopOpacity="0" />
        </radialGradient>
        <radialGradient ref={departingReflection} id={id + '-departing-reflection'}
          cy="13" r="25" gradientUnits="userSpaceOnUse" href={`#${id}-reflection`} />
      </defs>
      <use href={`#${id}-drop`} fill={`url(#${id}-glass)`} />
      <use href={`#${id}-drop`} fill={`url(#${id}-reflection)`} />
      <use ref={departingGlint} href={`#${id}-drop`} fill={`url(#${id}-departing-reflection)`} opacity="0" />
    </svg>
  </div>
}
