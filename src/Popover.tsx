import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FocusEvent, PointerEvent, ReactNode } from 'react'
import { artwork } from './artwork'
import type { AddNodeConnection } from './CanvasConnections'
import { folderChildren } from './projects'
import type { CanvasPoint, Project, ProjectCommand } from './projects'
import { clamp, px } from './ui'

export type Menu = { anchor: HTMLElement } & (
  | { kind: 'plugins' | 'help' }
  | { kind: 'card'; id: string; point?: CanvasPoint; tracksPointer: boolean }
  | { kind: 'add'; point: CanvasPoint; position: CanvasPoint; connection?: AddNodeConnection }
)

export type AddNodeCapability = '生图' | '文本'

interface CanvasMenuOption {
  name: string
  description: string
  icon: string
  action: string
  capability?: AddNodeCapability
}

const canvasGroups: { title: string; options: CanvasMenuOption[] }[] = [
  {
    title: '添加节点',
    options: [
      { name: '图片', description: '宣传图、海报、封面', icon: artwork.addImage, action: 'canvas-add-image', capability: '生图' },
      { name: '文本', description: '提示词、脚本、广告词', icon: artwork.addText, action: 'canvas-add-text', capability: '文本' },
      { name: '视频', description: '短剧、广告、宣传视频', icon: artwork.addVideo, action: 'canvas-add-video' },
      { name: '音频', description: '配乐、音效、音乐', icon: artwork.addAudio, action: 'canvas-add-audio' },
    ],
  },
  { title: '添加资源', options: [{ name: '上传', description: '选择本地图片', icon: artwork.upload, action: 'canvas-upload-image' }] },
]

const canvasShortcuts = [
  { label: '平移', keys: ['滚轮'] },
  { label: '缩放画布', keys: ['⌘ / Ctrl', '滚轮'] },
  { label: '拖动画布', keys: ['空格', '鼠标左键'] },
  { label: '撤回', keys: ['⌘ / Ctrl', 'Z'] },
  { label: '重做', keys: ['⌘ / Ctrl', 'Shift', 'Z'] },
  { label: '复制 / 粘贴', keys: ['⌘ / Ctrl', 'C / V'] },
  { label: '换行', keys: ['Shift', '↩︎'] },
  { label: '退出功能', keys: ['Esc'] },
  { label: '删除卡片', keys: ['Backspace / Delete'] },
]

interface PopoverProps {
  pluginPanel: ReactNode
  menu: Menu | null
  projects: Project[]
  onClose: (restoreFocus?: boolean) => void
  onProjectCommand: (command: ProjectCommand, item: Project) => void
  onMove: (item: Project, folderId?: string) => void
  onCreateFolder: (item: Project) => void
  onAdd: (position: CanvasPoint, capability: AddNodeCapability, connection?: AddNodeConnection) => void
  onUpload: (position: CanvasPoint) => void
}

export function Popover({ menu, projects, pluginPanel, onClose, onProjectCommand, onMove, onCreateFolder, onAdd, onUpload }: PopoverProps) {
  const container = useRef<HTMLDivElement>(null)
  const subMenu = useRef<HTMLDivElement>(null)
  const moveButton = useRef<HTMLButtonElement>(null)
  const [moveOpen, setMoveOpen] = useState(false)
  const [last, setLast] = useState(menu)
  const cardTimer = useRef<number>(undefined)
  const folderTimer = useRef<number>(undefined)
  const fadeTimer = useRef<number>(undefined)
  const panel = menu ?? last
  const item = panel?.kind === 'card' ? projects.find((project) => project.id === panel.id) : undefined

  function alignHighlight(option: HTMLElement) {
    const highlight = option.closest('.card-menu, .canvas-add-menu')?.querySelector<HTMLElement>(':scope > .card-menu-highlight')
    if (!highlight) return
    highlight.style.height = px(option.offsetHeight)
    highlight.style.transform = 'translateY(' + px(option.offsetTop) + ')'
    highlight.classList.add('is-visible')
  }

  function highlightOption(option: HTMLElement) {
    if (panel?.kind === 'add') {
      container.current?.querySelector('.canvas-add-row.is-active')?.classList.remove('is-active')
      option.classList.add('is-active')
    }
    alignHighlight(option)
  }

  function scheduleCardClose(ms: number) {
    window.clearTimeout(cardTimer.current)
    if (menu?.kind !== 'card' || !menu.tracksPointer) return
    cardTimer.current = window.setTimeout(() => {
      if (!container.current?.matches(':hover')) onClose(container.current?.contains(document.activeElement))
    }, ms)
  }

  useLayoutEffect(() => {
    const popup = container.current
    if (!menu || !popup) {
      if (last?.kind === 'card') {
        fadeTimer.current = window.setTimeout(() => setLast(null), 160)
        return () => window.clearTimeout(fadeTimer.current)
      }
      if (last) setLast(null)
      return
    }

    setLast(menu)
    setMoveOpen(false)
    popup.querySelectorAll('.card-menu-highlight.is-visible, .canvas-add-row.is-active').forEach((node) => node.classList.remove('is-visible', 'is-active'))
    const bounds = menu.anchor.getBoundingClientRect()
    const point = 'point' in menu ? menu.point : undefined
    const x = point?.x ?? bounds.right - popup.offsetWidth
    const y = point?.y ?? (menu.kind === 'help' ? bounds.top - popup.offsetHeight - 6 : bounds.bottom + 6)
    const left = clamp(x, 8, innerWidth - popup.offsetWidth - 8)
    const top = clamp(y, 8, innerHeight - popup.offsetHeight - 8)
    popup.style.left = px(left)
    popup.style.top = px(top)
    if (menu.kind === 'add') {
      popup.style.setProperty('--canvas-add-open-origin', px(x - left) + ' ' + px(y - top))
      const first = popup.querySelector<HTMLElement>('.canvas-add-row')
      if (first) highlightOption(first)
    }
    if (menu.kind === 'add' || menu.kind === 'help') popup.focus({ preventScroll: true })
    else popup.querySelector('button')?.focus({ preventScroll: true })

    scheduleCardClose(900)
    return () => {
      window.clearTimeout(cardTimer.current)
      window.clearTimeout(folderTimer.current)
    }
  }, [menu, last])

  function closeMove(focus = false) {
    window.clearTimeout(folderTimer.current)
    if (focus || subMenu.current?.contains(document.activeElement)) moveButton.current?.focus({ preventScroll: true })
    setMoveOpen(false)
  }

  function openMove(focus = false) {
    const popup = container.current
    const submenu = subMenu.current
    const trigger = moveButton.current
    if (!popup || !submenu || !trigger) return
    window.clearTimeout(folderTimer.current)
    const bounds = popup.getBoundingClientRect()
    const width = submenu.offsetWidth
    const x = bounds.right + width <= innerWidth - 8 ? bounds.right - 1 : bounds.left - width + 1
    submenu.style.left = px(clamp(x, 8, innerWidth - 8 - width) - bounds.left)
    submenu.style.top = px(clamp(bounds.top + trigger.offsetTop, 8, innerHeight - 8 - submenu.offsetHeight) - bounds.top)
    setMoveOpen(true)
    if (focus) requestAnimationFrame(() => {
      if (submenu.isConnected && !submenu.inert) submenu.querySelector('button')?.focus({ preventScroll: true })
    })
  }

  useEffect(() => {
    if (!menu) return
    // A dragged connection opens the add menu on pointerup, before the browser dispatches its click.
    const outsideEvent = menu.kind === 'add' && menu.connection ? 'pointerdown' : 'click'
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (moveOpen) closeMove(true)
      else onClose(true)
    }
    function outside(event: MouseEvent) {
      if (!(event.target instanceof Node) || container.current?.contains(event.target)) return
      if (menu?.kind !== 'add' && menu?.anchor.contains(event.target)) return
      onClose()
    }
    const close = () => onClose()
    document.addEventListener('keydown', onKey)
    document.addEventListener(outsideEvent, outside, true)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, { passive: true })
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener(outsideEvent, outside, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close)
    }
  }, [menu, moveOpen, onClose])

  function hover(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch') return
    const target = event.target as Element
    if (panel?.kind === 'add') {
      const row = target.closest<HTMLElement>('.canvas-add-row')
      if (row) highlightOption(row)
      return
    }
    if (panel?.kind !== 'card') return
    const option = target.closest<HTMLElement>('#popover button')
    if (option) highlightOption(option)
    if (event.pointerType !== 'mouse') return
    if (target.closest('.move-folder-menu')) window.clearTimeout(folderTimer.current)
    else if (option === moveButton.current) openMove()
    else if (option && moveOpen) {
      window.clearTimeout(folderTimer.current)
      folderTimer.current = window.setTimeout(() => closeMove(), 120)
    }
  }

  function focus(event: FocusEvent<HTMLDivElement>) {
    if (!event.target.matches(':focus-visible')) return
    const option = event.target.closest<HTMLElement>(panel?.kind === 'add' ? '.canvas-add-row' : '#popover button')
    if (option && (panel?.kind === 'card' || panel?.kind === 'add')) highlightOption(option)
  }

  if (!panel) return null
  const card = panel.kind === 'card'
  const add = panel.kind === 'add'
  const help = panel.kind === 'help'
  const plugins = panel.kind === 'plugins'
  const className = ['popover', card && 'card-menu', add && 'canvas-add-menu', help && 'canvas-help-menu', plugins && 'plugins-menu', menu && 'is-open'].filter(Boolean).join(' ')
  const destinations = item?.type === 'canvas' ? projects.filter((folder) => folder.type === 'folder' && !folder.trashed && folder.id !== item.folder) : []

  function cardAction(action: ProjectCommand, label: string) {
    return <button type="button" data-action={action} data-id={item?.id} onClick={() => { if (item) onProjectCommand(action, item) }}>{label}</button>
  }

  return <div ref={container} id="popover" className={className} tabIndex={-1} hidden={!menu && !card} inert={!menu}
    role={add || help || plugins ? 'dialog' : undefined} aria-label={add ? '添加节点和资源' : undefined}
    aria-labelledby={help ? 'canvas-shortcuts-heading' : plugins ? 'plugins-heading' : undefined}
    onPointerOver={hover} onFocus={focus}
    onPointerEnter={() => window.clearTimeout(cardTimer.current)}
    onPointerLeave={() => {
      if (!card) return
      container.current?.querySelectorAll('.card-menu-highlight.is-visible').forEach((node) => node.classList.remove('is-visible'))
      scheduleCardClose(180)
    }}>
    {(card || add) && <span className="card-menu-highlight" aria-hidden="true" />}
    {menu?.kind === 'plugins' && pluginPanel}
    {help && <>
      <h2 id="canvas-shortcuts-heading">画布快捷键</h2>
      <dl className="canvas-shortcuts">
        {canvasShortcuts.map(({ label, keys }) => <div className="canvas-shortcut-row" key={label}>
          <dt>{label}</dt>
          <dd>{keys.map((key, index) => <Fragment key={key}>
            {index > 0 && <span>+</span>}
            <kbd data-secondary={['滚轮', '鼠标左键', 'Z', '↩︎'].includes(key) || undefined}>{key}</kbd>
          </Fragment>)}</dd>
        </div>)}
      </dl>
    </>}
    {panel.kind === 'add' && canvasGroups.map((group, index) => <section className="canvas-add-group" key={group.title} aria-labelledby={'canvas-add-group-' + (index + 1)}>
      <h2 className="canvas-add-heading" id={'canvas-add-group-' + (index + 1)}>{group.title}</h2>
      {group.options.map(({ name, description, icon, action, capability }) => {
        let activate: (() => void) | undefined
        if (capability) activate = () => onAdd(panel.position, capability, panel.connection)
        else if (action === 'canvas-upload-image') activate = () => onUpload(panel.position)
        return <button key={name} className="canvas-add-row" type="button" data-action={action}
          aria-disabled={!activate || undefined} onClick={activate}>
          <span className="canvas-add-icon"><img src={icon} alt="" /></span>
          <span className="canvas-add-copy"><span>{name}</span><small>{description}</small></span>
        </button>
      })}
    </section>)}
    {card && item && (item.trashed
      ? <>{cardAction('restore', '恢复')}{cardAction('permanent-delete', '彻底删除')}</>
      : item.type === 'folder'
        ? <>{cardAction('rename', '重命名')}{cardAction('trash-item', '删除文件夹')}</>
        : <>
          {cardAction('open', '打开')}{cardAction('rename', '重命名')}{cardAction('change-cover', '修改封面')}{cardAction('duplicate', '创建副本')}
          <button ref={moveButton} type="button" className="menu-row" data-action="move-menu" data-id={item.id} aria-expanded={moveOpen} aria-controls="move-folder-menu" onClick={() => openMove(true)}>
            <span>移动至文件夹</span><span aria-hidden="true">›</span>
          </button>
          {cardAction('trash-item', '删除画布')}
          <div ref={subMenu} id="move-folder-menu" className={moveOpen ? 'popover card-menu move-folder-menu is-open' : 'popover card-menu move-folder-menu'}
            role="group" aria-label="移动至文件夹" inert={!moveOpen || !menu}>
            <span className="card-menu-highlight" aria-hidden="true" />
            {destinations.length
              ? destinations.map((folder) => <button key={folder.id} type="button" className="menu-row" data-action="move-to-folder" data-id={item.id} data-folder={folder.id} onClick={() => onMove(item, folder.id)}>
                <span>{folder.name}</span><small>{folderChildren(projects, folder.id).length} 个项目</small>
              </button>)
              : <p>暂无可移动的文件夹</p>}
            <button type="button" className="menu-row" data-action="create-folder" onClick={() => onCreateFolder(item)}>
              <span>新建文件夹</span><img src={artwork.addTab} alt="" width="16" height="16" />
            </button>
            {item.folder && <button type="button" className="menu-row" data-action="move-out-of-folder"
              onClick={() => onMove(item)}>移出文件夹</button>}
          </div>
        </>)}
  </div>
}
