import { Component, createRef } from 'react'
import { artwork } from './artwork'
import type { Project } from './projects'
import { px } from './ui'

export interface WorkspaceTabsProps {
  activeId: string | null
  openProjects: Project[]
  assetsOpen: boolean
  assetsActive: boolean
  onHome: () => void
  onAssets: () => void
  onCloseAssets: () => void
  onCreate: () => void
  onOpen: (id: string) => void
  onClose: (id: string) => void
}

type Tab = { id?: string; name: string }
type Exit = { preview: HTMLElement; bounds: DOMRect; clippedLeft: number; clippedRight: number }
type ListSnapshot = { kind: 'list'; width: number; positions: Map<string, number>; exits: Exit[] }
type SelectionBounds = { x: number; y: number; width: number }
type TabSnapshot = ListSnapshot | { kind: 'selection'; from: SelectionBounds }

const closingMotion = { duration: 360, delay: 40, easing: 'cubic-bezier(.34, 1.56, .64, 1)' }
const openingMotion = { duration: 340, easing: 'cubic-bezier(.3, .9, .25, 1)' }
const selectionMotion = { duration: 460, easing: 'cubic-bezier(.3, 1.36, .52, 1)' }
const tabKey = ({ id }: Tab) => id === undefined ? 'assets' : `project:${id}`

export class WorkspaceTabs extends Component<WorkspaceTabsProps, object, TabSnapshot | null> {
  private readonly bar = createRef<HTMLElement>()
  private readonly list = createRef<HTMLDivElement>()
  private readonly exits = createRef<HTMLDivElement>()
  private readonly selection = createRef<HTMLSpanElement>()
  private readonly animations = new Set<Animation>()
  private frame: number | undefined
  private selectionFrame: number | undefined
  private selectionAnimation: Animation | undefined

  private tabs(): Tab[] {
    const { openProjects, assetsOpen } = this.props
    return assetsOpen ? [...openProjects, { name: '资产' }] : openProjects
  }

  private items() {
    return [...(this.list.current?.querySelectorAll<HTMLElement>(':scope > [data-tab-key]') ?? [])]
  }

  getSnapshotBeforeUpdate(previous: WorkspaceTabsProps): TabSnapshot | null {
    const bar = this.bar.current
    const list = this.list.current
    if (!bar || !list || matchMedia('(prefers-reduced-motion: reduce)').matches) return null

    const items = this.items()
    const nextKeys = new Set(this.tabs().map(tabKey))
    if (items.length === nextKeys.size && items.every((item) => nextKeys.has(item.dataset.tabKey!))) {
      if (previous.activeId === this.props.activeId && previous.assetsActive === this.props.assetsActive) return null
      // The list's entry and exit animations own the layout while tabs are opening or closing.
      if (this.frame !== undefined || this.animations.size) return null
      const origin = this.selectionAnimation ? this.selection.current : bar.querySelector<HTMLElement>('[aria-current="page"]')
      const from = this.selectionBounds(bar, origin)
      return from ? { kind: 'selection', from } : null
    }

    const frame = bar.getBoundingClientRect()
    const clip = list.getBoundingClientRect()
    const positions = new Map<string, number>()
    const exits: Exit[] = []
    for (const item of items) {
      const key = item.dataset.tabKey!
      const bounds = item.getBoundingClientRect()
      positions.set(key, bounds.left - frame.left)
      if (nextKeys.has(key) || bounds.right <= clip.left || bounds.left >= clip.right) continue

      const button = item.querySelector<HTMLElement>('.project-tab')!
      const style = getComputedStyle(button)
      const preview = button.cloneNode(true) as HTMLElement
      preview.removeAttribute('data-id')
      preview.removeAttribute('data-action')
      preview.removeAttribute('aria-current')
      preview.style.color = style.color
      preview.style.backgroundColor = button.hasAttribute('aria-current') ? 'var(--workspace-tab-highlight)' : style.backgroundColor
      preview.style.width = px(bounds.width)
      exits.push({
        preview,
        bounds: new DOMRect(bounds.left - frame.left, bounds.top - frame.top, bounds.width, bounds.height),
        clippedLeft: Math.max(0, clip.left - bounds.left),
        clippedRight: Math.max(0, bounds.right - clip.right),
      })
    }
    return { kind: 'list', width: frame.width, positions, exits }
  }

  componentDidUpdate(_previous: WorkspaceTabsProps, _state: object, snapshot: TabSnapshot | null) {
    if (!snapshot) return
    this.cancelSelectionMotion()
    if (snapshot.kind === 'selection') {
      this.selectionFrame = requestAnimationFrame(() => {
        this.selectionFrame = undefined
        this.playSelectionMotion(snapshot.from)
      })
      return
    }
    this.cancelMotion()
    // The workspace scrolls the focused tab into view in its layout effect.
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      this.playMotion(snapshot)
    })
  }

  componentWillUnmount() {
    this.cancelSelectionMotion()
    this.cancelMotion()
  }

  private selectionBounds(bar: HTMLElement, element: HTMLElement | null): SelectionBounds | undefined {
    if (!element) return
    const frame = bar.getBoundingClientRect()
    const bounds = element.getBoundingClientRect()
    const list = this.list.current
    const clip = list?.contains(element) ? list.getBoundingClientRect() : frame
    const left = Math.max(bounds.left, clip.left)
    const right = Math.min(bounds.right, clip.right)
    if (right <= left) return
    return { x: left - frame.left, y: bounds.top - frame.top, width: right - left }
  }

  private cancelSelectionMotion() {
    if (this.selectionFrame !== undefined) cancelAnimationFrame(this.selectionFrame)
    this.selectionFrame = undefined
    this.selectionAnimation?.cancel()
    this.selectionAnimation = undefined
    this.bar.current?.removeAttribute('data-selection-moving')
  }

  private playSelectionMotion(from: SelectionBounds) {
    const bar = this.bar.current
    const selection = this.selection.current
    if (!bar || !selection || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const to = this.selectionBounds(bar, bar.querySelector<HTMLElement>('[aria-current="page"]'))
    if (!to || (Math.abs(from.x - to.x) < .5 && Math.abs(from.width - to.width) < .5)) return

    bar.dataset.selectionMoving = ''
    const animation = selection.animate([from, to].map(({ x, y, width }) => ({ translate: `${px(x)} ${px(y)}`, width: px(width) })),
      { ...selectionMotion, fill: 'both' })
    this.selectionAnimation = animation
    animation.onfinish = () => {
      if (this.selectionAnimation === animation) this.cancelSelectionMotion()
    }
  }

  private cancelMotion() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.frame = undefined
    for (const animation of this.animations) animation.cancel()
    this.animations.clear()
    this.exits.current?.replaceChildren()
  }

  private animate(element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions, finish?: () => void) {
    const animation = element.animate(frames, { ...options, fill: 'backwards' })
    this.animations.add(animation)
    animation.onfinish = () => {
      this.animations.delete(animation)
      finish?.()
    }
  }

  private playMotion(snapshot: ListSnapshot) {
    const bar = this.bar.current
    const exitLayer = this.exits.current
    if (!bar || !exitLayer || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const frame = bar.getBoundingClientRect()
    const items = this.items()
    const positions = items.map((item) => item.getBoundingClientRect().left - frame.left)
    const closing = items.length < snapshot.positions.size
    const timing = closing ? closingMotion : openingMotion
    if (Math.abs(snapshot.width - frame.width) >= .5) {
      this.animate(bar, [{ width: px(snapshot.width) }, { width: px(frame.width) }], timing)
    }

    for (const [index, item] of items.entries()) {
      const oldX = snapshot.positions.get(item.dataset.tabKey!)
      if (oldX === undefined) {
        this.animate(item, [{ clipPath: 'inset(0 100% 0 0 round 8px)' }, { clipPath: 'inset(0 0 0 0 round 8px)' }], openingMotion)
        const content = item.querySelector<HTMLElement>('.project-tab-content')!
        this.animate(content, [{ translate: '-10px', opacity: 0 }, { translate: '0px', opacity: 1 }], {
          duration: 300, delay: 50, easing: 'cubic-bezier(.3, .9, .3, 1)',
        })
      } else if (Math.abs(oldX - positions[index]) >= .5) {
        this.animate(item, [{ translate: px(oldX - positions[index]) }, { translate: '0px' }], timing)
      }
    }

    for (const { preview, bounds, clippedLeft, clippedRight } of snapshot.exits) {
      const exit = document.createElement('div')
      exit.className = 'project-tab-exit'
      Object.assign(exit.style, { left: px(bounds.left), top: px(bounds.top), width: px(bounds.width), height: px(bounds.height) })
      exit.append(preview)
      exitLayer.append(exit)
      const reveal = (width: number) => `inset(0 ${px(Math.max(clippedRight, bounds.width - width))} 0 ${px(clippedLeft)})`
      this.animate(exit, [
        { clipPath: reveal(bounds.width), opacity: 1 },
        { clipPath: reveal(bounds.width * .34), opacity: .8, offset: .6 },
        { clipPath: reveal(0), opacity: 0 },
      ], { duration: 260, easing: 'cubic-bezier(.6, 0, .25, 1)' }, () => exit.remove())
    }
  }

  render() {
    const { activeId, assetsActive, onHome, onAssets, onCloseAssets, onCreate, onOpen, onClose } = this.props
    return <nav ref={this.bar} className="tabs" aria-label="工作区标签页">
      <button className="home-tab" type="button" data-action="home" aria-current={!activeId && !assetsActive ? 'page' : undefined} onClick={onHome}>
        <img src={artwork.home} alt="" width="16" height="16" />主页
      </button>
      <span className="tab-divider" aria-hidden="true" />
      <div className="open-tabs" ref={this.list}>
        {this.tabs().map((tab) => {
          const { id, name } = tab
          return <div className="project-tab-item" key={tabKey(tab)} data-tab-key={tabKey(tab)}>
            <button className="project-tab" type="button" data-action={id ? 'tab' : 'assets-tab'} data-id={id}
              aria-current={(id ? activeId === id : assetsActive) ? 'page' : undefined} onClick={() => id ? onOpen(id) : onAssets()}>
              <span className="project-tab-content"><img src={artwork.projectTab} alt="" width="14" height="14" /><span>{name}</span></span>
            </button>
            <button className="project-tab-close" type="button" data-action={id ? 'close-tab' : 'close-assets-tab'} data-id={id}
              aria-label={'关闭标签 ' + name} onClick={() => id ? onClose(id) : onCloseAssets()}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </button>
          </div>
        })}
      </div>
      <button className="new-tab" type="button" data-action="create" title="创建画布" aria-label="创建画布" onClick={onCreate}>
        <img src={artwork.addTab} alt="" width="16" height="16" />
      </button>
      <div className="tab-selection-layer" aria-hidden="true"><span className="tab-selection-pill" ref={this.selection} /></div>
      <div className="project-tab-exits" ref={this.exits} aria-hidden="true" inert />
    </nav>
  }
}
