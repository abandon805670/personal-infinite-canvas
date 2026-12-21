import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import type { AssetCategory, AssetCollection, AssetPreview } from './assetLibraryData'
import { artwork } from './artwork'
import { InlineNameInput } from './InlineNameInput'
import { useFolderProjectDrag } from './useFolderProjectDrag'
import { WorkspaceImage } from './WorkspaceImage'
import { WorkspaceTabs } from './WorkspaceTabs'
import type { WorkspaceTabsProps } from './WorkspaceTabs'
import { canvasCover, folderChildren, isInTrash, projectTimeLabel } from './projects'
import type { CanvasProject, Project, ProjectFilter, ViewGroup, ViewMode, ViewModes } from './projects'
import { px, useUtilityHints } from './ui'

interface TopbarProps extends WorkspaceTabsProps {
  panel?: string
  onUtility: (kind: 'plugins' | 'settings', anchor: HTMLElement) => void
}

export function Topbar({ panel, onUtility, ...tabs }: TopbarProps) {
  const hints = useUtilityHints('.icon-button', (group, control) => {
    group.dataset.utilityTarget = control.dataset.action
  })

  return <header className="topbar">
    {import.meta.env.MODE !== 'web' && <img className="window-mark" src={artwork.windowMark} alt="" width="60" height="14" />}
    <WorkspaceTabs {...tabs} />
    <div className="utilities" {...hints}>
      <button className="icon-button" type="button" data-action="plugins" aria-label="插件" aria-haspopup="dialog" aria-expanded={panel === 'plugins'} onClick={(event) => onUtility('plugins', event.currentTarget)}>
        <img src={artwork.plugins} alt="" width="20" height="20" />
      </button>
      <button className="icon-button" type="button" data-action="settings" aria-label="设置" aria-haspopup="dialog" aria-controls="workspace-settings" aria-expanded={panel === 'settings'} onClick={(event) => onUtility('settings', event.currentTarget)}>
        <img src={artwork.settings} alt="" width="20" height="20" />
      </button>
      <span className="utility-tooltip" aria-hidden="true">
        <span data-utility-label="plugins">插件</span>
        <span data-utility-label="settings">设置</span>
      </span>
    </div>
  </header>
}

const filters: [ProjectFilter, string][] = [
  ['recent', '最近使用'], ['folders', '文件夹'], ['canvases', '无限画布'], ['trash', '回收站'],
]

function ViewToggle({ group, current, onView }: {
  group: ViewGroup; current: ViewMode; onView: (group: ViewGroup, mode: ViewMode) => void
}) {
  return <div className="view-toggle" role="group" aria-label={group === 'assets' ? '资产视图' : '项目视图'}>
    {(['grid', 'list'] as const).map((mode) => {
      const label = mode === 'grid' ? '网格视图' : '列表视图'
      return <button key={mode} type="button" data-view={group} data-mode={mode} aria-pressed={current === mode} title={label} aria-label={label} onClick={() => onView(group, mode)}>
        <img src={artwork[mode]} alt="" width="20" height="20" />
      </button>
    })}
  </div>
}

function Assets({ collection, mode, onView, onPreview, onOpenAssets }: {
  collection: AssetCollection
  mode: ViewMode; onView: (group: ViewGroup, mode: ViewMode) => void; onPreview: (asset: AssetPreview) => void
  onOpenAssets: (category: AssetCategory) => void
}) {
  const images = collection.filter((asset) => asset.type === 'image').slice(0, 4)
  const prompts = collection.filter((asset) => asset.type === 'prompt').slice(0, 4)
  return <section className="assets-section" aria-labelledby="assets-title">
    <div className="section-head">
      <h2 id="assets-title">资产</h2>
      <ViewToggle group="assets" current={mode} onView={onView} />
    </div>
    <div className="assets" id="assets">
      <section className="asset-group" aria-labelledby="asset-images-title">
        <div className="asset-group-head">
          <h3 id="asset-images-title">图片</h3>
          <button className="asset-arrow" type="button" aria-label="查看全部图片" onClick={() => onOpenAssets('image')}>
            <img src={artwork.assetArrow} alt="" width="24" height="24" />
          </button>
        </div>
        <div className={mode === 'list' ? 'asset-grid asset-list' : 'asset-grid'} id="asset-grid">
          {images.map((asset) => <button key={asset.id} className="asset" type="button" data-action="asset"
            data-id={asset.id} aria-label={'预览' + asset.name} onClick={() => onPreview(asset)}>
            <WorkspaceImage source={asset.source} alt="" width="262" height="262" draggable={false} referrerPolicy="no-referrer" />
            <span>{asset.name}</span>
          </button>)}
          {!images.length && <p className="asset-empty">暂无收藏的图片</p>}
        </div>
      </section>
      <section className="asset-group" aria-labelledby="asset-prompts-title">
        <div className="asset-group-head">
          <h3 id="asset-prompts-title">提示词</h3>
          <button className="asset-arrow" type="button" aria-label="查看全部提示词" onClick={() => onOpenAssets('prompt')}>
            <img src={artwork.assetArrow} alt="" width="24" height="24" />
          </button>
        </div>
        {prompts.map((asset) => <article className="asset-note" key={asset.id}>
          <header className="asset-note-meta"><span>{asset.name}</span><small>{asset.time}</small></header>
          <p>{asset.content}</p>
        </article>)}
        {!prompts.length && <p className="asset-empty">暂无收藏的提示词</p>}
      </section>
    </div>
  </section>
}

function FolderCover({ children }: { children: CanvasProject[] }) {
  const previews = children.slice(0, 3)
  const sheets = [undefined, undefined, undefined, ...previews].slice(-3)
  return <span className="folder-cover" data-preview-count={previews.length} aria-hidden="true">
    <img className="folder-back folder-surface" src={artwork.folderBackSurface} alt="" />
    <img className="folder-back folder-edge" src={artwork.folderBackEdge} alt="" />
    {sheets.map((project, index) => {
      const position = ['first', 'second', 'third'][index]
      const className = 'folder-sheet ' + position
      if (!project) return <span key={position} className={className} />
      const cover = canvasCover(project)
      if (cover) return <WorkspaceImage key={position} className={className + ' has-project photo'} source={cover} alt="" draggable={false} />
      return <span key={position} className={className + ' has-project'}><img src={artwork.mountain} alt="" /></span>
    })}
    <span className="folder-glass" />
    <img className="folder-front folder-surface" src={artwork.folderFrontSurface} alt="" />
    <img className="folder-front folder-edge" src={artwork.folderFrontEdge} alt="" />
    <span className="folder-glass-tint" />
    <span className="folder-drop-rim" />
  </span>
}

type MenuHandler = (item: Project, anchor: HTMLButtonElement, event: MouseEvent<HTMLElement>) => void

function ProjectCard({ item, now, children, renaming, expanded, onMenu, onOpen, onRename, onName, onDrag, dropDestination }: {
  item: Project; now: number; children: CanvasProject[]; renaming: boolean; expanded: boolean; onMenu: MenuHandler
  onOpen: (item: Project) => void; onRename: (id: string) => void; onName: (id: string, name?: string) => void
  onDrag?: (event: PointerEvent<HTMLDivElement>, project: CanvasProject) => void
  dropDestination?: boolean
}) {
  const more = useRef<HTMLButtonElement>(null)
  const edit = useRef<HTMLButtonElement>(null)
  const focusEdit = useRef(false)
  const folder = item.type === 'folder'
  const cover = folder ? undefined : canvasCover(item)

  useLayoutEffect(() => {
    if (!renaming && focusEdit.current) {
      focusEdit.current = false
      edit.current?.focus({ preventScroll: true })
    }
  }, [renaming])

  function open(event: MouseEvent<HTMLElement>) {
    if (item.trashed && more.current) onMenu(item, more.current, event)
    else onOpen(item)
  }

  return <article className={folder ? 'tile folder' : 'tile'} data-id={item.id}
    data-folder-destination={dropDestination ? item.id : undefined} onContextMenu={(event) => {
    if (!more.current) return
    event.preventDefault()
    onMenu(item, more.current, event)
  }}>
    <div className="tile-main" data-action="open" data-folder-draggable={Boolean(onDrag) || undefined} onClick={open}
      onDragStart={onDrag ? (event) => event.preventDefault() : undefined}
      onPointerDown={onDrag && !folder ? (event) => onDrag(event, item) : undefined}>
      {folder ? <FolderCover>{children}</FolderCover> : <span className="tile-cover" aria-hidden="true">
        {cover
          ? <WorkspaceImage className="canvas-thumbnail" source={cover} alt="" draggable={false} />
          : <><img className="mountain" src={artwork.mountain} alt="" /><img className="sun" src={artwork.sun} alt="" /></>}
      </span>}
      <button className="tile-open" type="button" data-action="open" aria-label={(item.trashed ? '回收站操作 ' : '打开') + item.name} />
      <span className="tile-caption">
        <span className={renaming ? 'tile-name is-renaming' : 'tile-name'}>
          <strong hidden={renaming}>{item.name}</strong>
          {!item.trashed && <button ref={edit} className="card-edit" type="button" data-action="rename" aria-label={'重命名 ' + item.name} hidden={renaming}
            onClick={(event) => { event.stopPropagation(); onRename(item.id) }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15.9 4.5a2.1 2.1 0 0 1 3 3L9 17.4l-4.4 1 1-4.4Z" /><path d="m13.5 6.9 3 3M12 19h8" />
            </svg>
          </button>}
          {renaming && <InlineNameInput name={item.name} label="项目名称" className="card-name-input" onFinish={(value, refocus) => {
            focusEdit.current = Boolean(refocus)
            onName(item.id, value)
          }} />}
        </span>
        <small>{projectTimeLabel(item, now)}</small>{folder && <span className="folder-count"><b>{children.length}</b>个项目</span>}
      </span>
    </div>
    <button ref={more} className="card-more css-more" type="button" data-action="more" aria-expanded={expanded} aria-label={item.name + '的更多操作'} onClick={(event) => onMenu(item, event.currentTarget, event)} />
  </article>
}

interface HomeProps {
  hidden: boolean
  collection: AssetCollection
  projects: Project[]
  folder: Project | undefined
  filter: ProjectFilter
  views: ViewModes
  renaming: string | null
  menuProject?: string
  onFilter: (filter: ProjectFilter) => void
  onView: (group: ViewGroup, mode: ViewMode) => void
  onPreview: (asset: AssetPreview) => void
  onOpenAssets: (category: AssetCategory) => void
  onBack: () => void
  onCreate: () => void
  onOpen: (item: Project) => void
  onMove: (item: CanvasProject, folderId?: string) => boolean
  onMenu: MenuHandler
  onRename: (id: string) => void
  onName: (id: string, name?: string) => void
}

export function Home({ hidden, collection, projects, folder, filter, views, renaming, menuProject, onFilter, onView,
  onPreview, onOpenAssets, onBack, onCreate, onOpen, onMove, onMenu, onRename, onName }: HomeProps) {
  const filterGroup = useRef<HTMLDivElement>(null)
  const indicator = useRef<HTMLSpanElement>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (hidden) return
    const refresh = () => { if (!document.hidden) setNow(Date.now()) }
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [hidden])

  const dragFolderId = !hidden && folder?.type === 'folder' && !folder.trashed && filter !== 'trash' ? folder.id : undefined
  const visible = projects.filter((item) => {
    if (filter === 'trash') return item.trashed
    if (isInTrash(projects, item)) return false
    if (folder) return item.type === 'canvas' && item.folder === folder.id
    if (filter === 'folders') return item.type === 'folder'
    if (filter === 'canvases') return item.type === 'canvas'
    return item.type === 'folder' || !item.folder
  })
  const canMoveIntoFolder = !hidden && !folder && filter !== 'trash' && visible.some((item) => item.type === 'folder')
  const canDragProject = Boolean(dragFolderId || canMoveIntoFolder)
  const folderDrag = useFolderProjectDrag(canDragProject, dragFolderId, views.projects, onMove)

  useLayoutEffect(() => {
    const group = filterGroup.current
    const bar = indicator.current
    if (!group || !bar) return
    function align() {
      const selected = group?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      if (!selected?.offsetWidth || !bar) return
      bar.style.width = px(selected.offsetWidth)
      bar.style.height = px(selected.offsetHeight)
      bar.style.transform = `translate(${px(selected.offsetLeft)}, ${px(selected.offsetTop)})`
      bar.hidden = false
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(group)
    return () => observer.disconnect()
  }, [filter, folder, hidden])

  function moveHeroLight(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType === 'touch') return
    const button = event.currentTarget
    const { left, top, width, height } = button.getBoundingClientRect()
    const x = event.clientX - left
    const y = event.clientY - top
    button.style.setProperty('--hero-pointer-x', x / width * 100 + '%')
    button.style.setProperty('--hero-pointer-y', y / height * 100 + '%')
    button.classList.add('is-pointer-active')
  }

  return <div id="home" hidden={hidden}>
    <div className="home-background" aria-hidden="true" />
    <button className="hero" type="button" data-action="create" onClick={(event) => {
      event.currentTarget.classList.remove('is-pointer-active')
      onCreate()
    }} onPointerEnter={moveHeroLight} onPointerMove={moveHeroLight}
    onPointerLeave={(event) => event.currentTarget.classList.remove('is-pointer-active')}
    onPointerCancel={(event) => event.currentTarget.classList.remove('is-pointer-active')}>
      <span className="hero-shimmer" aria-hidden="true" />
      <img src={artwork.addHero} alt="" width="51" height="51" /><span>创建画布</span>
    </button>
    <div className="dashboard">
      <Assets collection={collection} mode={views.assets} onView={onView} onPreview={onPreview} onOpenAssets={onOpenAssets} />
      <section className="project-section" aria-labelledby="projects-title">
        <div className="section-head">
          <div className="filter-group project-heading" ref={folderDrag.heading}>
            {dragFolderId && <span className="project-drop-zone" ref={folderDrag.zone} aria-hidden="true">
              <span className="project-drop-glass" />
            </span>}
            <h1 id="projects-title">项目</h1>
            <div ref={filterGroup} className="filter-group" id="filters" role="group" aria-label="项目筛选" hidden={Boolean(folder)}>
              <span ref={indicator} className="filter-indicator" id="filter-indicator" aria-hidden="true" hidden />
              {filters.map(([value, label]) => <button key={value} className="filter" type="button" data-filter={value} aria-pressed={filter === value} onClick={() => onFilter(value)}>{label}</button>)}
            </div>
            <button className="folder-crumb" id="folder-crumb" type="button" data-action="folder-back" hidden={!folder} onClick={onBack}>‹ 返回项目</button>
            <span id="folder-name" hidden={!folder}>{folder?.name}</span>
            {dragFolderId && <span className="project-drop-hint" aria-hidden="true">松手移至项目</span>}
          </div>
          <ViewToggle group="projects" current={views.projects} onView={onView} />
        </div>
        <span ref={folderDrag.closingSlot} className="project-slot-exit" aria-hidden="true" />
        <div ref={folderDrag.grid} className={views.projects === 'list' ? 'projects list' : 'projects'} id="projects" aria-live="polite"
          {...folderDrag.projectsHandlers}>
          {visible.length ? visible.map((item) => <ProjectCard key={item.id} item={item} now={now} children={item.type === 'folder' ? folderChildren(projects, item.id) : []}
            renaming={renaming === item.id} expanded={menuProject === item.id} onMenu={onMenu} onOpen={onOpen} onRename={onRename} onName={onName}
            dropDestination={canMoveIntoFolder && item.type === 'folder'}
            onDrag={canDragProject && item.type === 'canvas' && item.folder === dragFolderId && renaming !== item.id
              ? folderDrag.start : undefined} />)
            : <p className="empty">{filter === 'trash' ? '回收站为空' : '暂无项目'}</p>}
        </div>
      </section>
    </div>
  </div>
}
