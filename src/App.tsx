import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { AssetLibrary } from './AssetLibrary'
import { collectAssets } from './assetLibraryData'
import type { AssetCategory, AssetPreview, ImageAssetStatus, LibraryAsset, SavedImageAsset, SavedPromptAsset } from './assetLibraryData'
import { Canvas, viewportNodeCenter } from './Canvas'
import { reduceMotion } from './CanvasZoom'
import { connectionEdges } from './CanvasConnections'
import type { AddNodeConnection } from './CanvasConnections'
import { cardBounds, selectionFrame } from './CanvasMarquee'
import { mediaNodeDimensions } from './CanvasMediaCard'
import { Home, Topbar } from './Home'
import { Popover } from './Popover'
import { PluginPanel } from './plugins/PluginPanel'
import { executePlugin } from './plugins/canvasPlugins'
import type { InstalledPlugin, PluginCanvas } from './plugins/canvasPlugins'
import { Settings } from './settings/Settings'
import { isUsableTaskImage, localImage, readImageSize, uniqueId, WorkspaceImage } from './WorkspaceImage'
import { imageCardDimensions, imageNodeDimensions } from './imageCardGeometry'
import type { ImageGridTile } from './imageGrid'
import { readOriginalImage } from './imageDownload'
import { generateText } from './textGeneration'
import { beginRequest, failRequest, recordParameters, runningTaskStatus } from './requestLog'
import { restoreRequestLogs, updateRequest } from './requestLogStore'
import { canvasRequest, pairingHint } from './serviceRequests'
import { prepareImageTask, taskHeaders, taskImage } from './imageGeneration'
import type { ImageGenerationStatus, TaskState } from './imageGeneration'
import { continueImageTask, currentChannelKey, recoverImageTask, shouldAutoRecoverCredentials } from './imageRecovery'
import type { ImageModelOption } from './settings/imageModels'
import { preferredChannelModel, useImageModels } from './settings/imageModels'
import { defaultPreferences, imageDraftDefaults, newImageCardSettings } from './settings/preferencesData'
import type { PreferencesState } from './settings/preferencesData'
import { isMissingImage, openWorkspace, replaceAssetMissingImages, replaceProjectMissingImages } from './workspaceStorage'
import type { WorkspaceData, WorkspaceStorage } from './workspaceStorage'
import { useWorkspaceAutosave } from './useWorkspaceAutosave'
import { initialWorkspaceNavigation, rememberWorkspaceNavigation } from './workspaceNavigation'
import { canvasGraph, repositionCanvasNodes, restoreCanvasGraph } from './canvasHistory'
import type { CanvasGraph, CanvasHistory, CanvasHistoryDirection, CanvasNodePositions } from './canvasHistory'
import type { AddNodeCapability, Menu } from './Popover'
import { activeImageBatch, currentImageDraft, displayedImageResult, imageGenerationSettings, imageResultBatches, isDerivedImageConnection, isInTrash, mapBatchSettingsImages, migrateImageSettings, recordProjectEdits, rememberImageResultSize, updateCanvasImageNode } from './projects'
import type { CanvasConnection, CanvasPoint, CanvasProject, CanvasViewport, FolderProject, ImageBatchSettings, ImageEditMode, ImageNode, ImageResult, ImageSize, ImageSource, LocalImage, MediaNode, Project, ProjectCommand, TextGenerationDraft, ViewGroup, ViewMode, ViewModes } from './projects'

const generationJobKey = (projectId: string, nodeId: string) => JSON.stringify([projectId, nodeId])
const canvasHistoryLimit = 100
const taskImageReadLimit = 3
const assetTabFocus = Symbol('assetTab')
type CanvasUpload = { projectId: string; position: CanvasPoint }
type ProjectChange = 'edit' | 'metadata'

const starterProjects: Project[] = [
  { id: 'starter-folder', type: 'folder', name: '未命名文件夹' },
  { id: 'starter-canvas', type: 'canvas', name: '未命名画布' },
]

function imageAssetId(projectId: string, node: ImageNode, { source, order, index }: ImageResult) {
  return typeof source === 'string'
    ? JSON.stringify(['result', projectId, node.id, order, index])
    : 'image:' + source.id
}

function promptAssetContent(node: ImageNode | MediaNode) {
  return 'capability' in node ? node.prompt : currentImageDraft(node)?.prompt.trim()
}

async function readImageFile(file: File) {
  const source = localImage(file)
  const blob = await readOriginalImage(source).catch(() => undefined)
  if (!blob) return
  const size = await readImageSize(blob).catch(() => undefined)
  if (!size?.width || !size.height) return
  return { name: file.name || '图片', source: { ...source, blob }, size }
}

function addCanvasConnection(project: CanvasProject, connection: CanvasConnection) {
  const { sourceId, targetId } = connection
  const connections = project.connections ?? []
  const textNodes = project.mediaNodes?.filter(({ capability }) => capability === '文本')
  const target = project.imageNodes?.find(({ id }) => id === targetId)
  if (sourceId === targetId ||
      (!project.imageNodes?.some(({ id }) => id === sourceId) && !textNodes?.some(({ id }) => id === sourceId)) ||
      (!(target && (!target.uploadedSize || isDerivedImageConnection(connection))) &&
        !textNodes?.some(({ id }) => id === targetId))) return project
  const existing = connections.find((edge) => edge.sourceId === sourceId && edge.targetId === targetId)
  if (!existing) return { ...project, connections: [...connections, { ...connection, id: uniqueId() }] }
  const draft = target?.batchDraft
  if (!draft?.connectionsAtRecall.some((edge) => edge.sourceId === sourceId && edge.id === existing.id) ||
      draft.settings.upstreamReferences.some(({ id }) => id === sourceId)) return project
  // Restore an explicitly picked source that the recalled batch did not use.
  return { ...project, connections: connections.map((edge) => edge === existing ? { ...edge, id: uniqueId() } : edge) }
}

function notifyTaskFinished(taskId: string) {
  if (typeof BroadcastChannel !== 'function') return
  try {
    const channel = new BroadcastChannel('infinite-canvas:tasks')
    try { channel.postMessage({ type: 'task-finished', taskId }) }
    finally { channel.close() }
  } catch { /* Broadcast failures must never block task cleanup. */ }
}

async function observeWithCrossTabLock(
  taskId: string,
  signal: AbortSignal,
  onStandby: () => void,
  onFinishedElsewhere: () => void,
  run: () => Promise<void>,
) {
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('infinite-canvas:tasks') : undefined
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks?.request) {
    try { await run() } finally { channel?.close() }
    return
  }
  const lockName = 'infinite-canvas:task:' + taskId
  let finishedElsewhere = false
  const waitAbort = new AbortController()
  const onSignalAbort = () => waitAbort.abort(signal.reason)
  signal.addEventListener('abort', onSignalAbort, { once: true })
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type === 'task-finished' && event.data.taskId === taskId) {
      finishedElsewhere = true
      waitAbort.abort('finished-elsewhere')
    }
  }
  channel?.addEventListener('message', onMessage)
  try {
    let owned = false
    await locks.request(lockName, { ifAvailable: true }, async lock => {
      if (!lock) return
      owned = true
      await run()
    })
    if (owned || signal.aborted) return
    onStandby()
    try {
      await locks.request(lockName, { signal: waitAbort.signal }, async () => {
        if (finishedElsewhere || signal.aborted) return
        await run()
      })
    } catch {
      if (finishedElsewhere && !signal.aborted) onFinishedElsewhere()
    }
  } finally {
    signal.removeEventListener('abort', onSignalAbort)
    channel?.removeEventListener('message', onMessage)
    channel?.close()
  }
}

function isUserActivelyEditing() {
  if (typeof document === 'undefined') return false
  const active = document.activeElement
  if (active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea, select'))) {
    return true
  }
  return Boolean(document.querySelector('.canvas-card-name-input, .card-name-input, dialog[open], [data-image-editor], [data-grid-splitting], .is-dragging-node, .is-connecting, .is-marquee-dragging'))
}

export function App() {
  const [startup, setStartup] = useState<{ storage?: WorkspaceStorage; version: number }>()
  const reloadWorkspace = useCallback(async (canCommit: () => boolean) => {
    if (!canCommit()) return false
    try {
      const storage = await openWorkspace()
      // Re-check after the async IndexedDB read so edits started mid-load are never overwritten.
      if (!canCommit()) return false
      flushSync(() => setStartup(previous => ({ storage, version: (previous?.version ?? 0) + 1 })))
      return true
    } catch {
      return false
    }
  }, [])

  useEffect(() => {
    let mounted = true
    void openWorkspace().then(
      (storage) => { if (mounted) setStartup({ storage, version: 0 }) },
      () => { if (mounted) setStartup({ version: 0 }) },
    )
    return () => { mounted = false }
  }, [])

  if (!startup) return <p className="workspace-loading" role="status">正在读取工作区…</p>
  return <Workspace key={startup.version} storage={startup.storage} restoreNavigation={startup.version > 0} onReloadWorkspace={reloadWorkspace} />
}

function Workspace({ storage, restoreNavigation, onReloadWorkspace }: {
  storage?: WorkspaceStorage
  restoreNavigation?: boolean
  onReloadWorkspace: (canCommit: () => boolean) => Promise<boolean>
}) {
  const saved = storage?.data
  const [initialView] = useState(() => initialWorkspaceNavigation(saved, restoreNavigation))
  const [projects, setProjectState] = useState(() => saved?.projects.map(migrateImageSettings) ?? recordProjectEdits([], starterProjects, Date.now()))
  const [activeId, setActiveId] = useState(initialView.activeId)
  const [openIds, setOpenIds] = useState(initialView.openIds)
  const [assetTab, setAssetTab] = useState(initialView.assetTab)
  const [imageAssets, setImageAssets] = useState(saved?.imageAssets ?? [])
  const [promptAssets, setPromptAssets] = useState(saved?.promptAssets ?? [])
  const [assetTransfers, setAssetTransfers] = useState<Record<string, 'saving' | 'failed'>>({})
  const [folderId, setFolderId] = useState(initialView.folderId)
  const [filter, setFilter] = useState(initialView.filter)
  const [views, setViews] = useState<ViewModes>(saved?.views ?? { assets: 'grid', projects: 'grid' })
  const [menu, setMenu] = useState<Menu | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [asset, setAsset] = useState<AssetPreview>()
  const [trashId, setTrashId] = useState<string | null>(null)
  const [newFolderCanvasId, setNewFolderCanvasId] = useState<string | null>(null)
  const [minimapOpen, setMinimapOpen] = useState(saved?.minimapOpen ?? false)
  const [showConnections, setShowConnections] = useState(saved?.showConnections ?? true)
  const [snapToGrid, setSnapToGrid] = useState(saved?.snapToGrid ?? false)
  const [preferences, setPreferences] = useState(() => saved?.preferences ?? defaultPreferences())
  const latestPreferences = useRef(preferences)
  useLayoutEffect(() => { latestPreferences.current = preferences }, [preferences])
  const [plugins, setPlugins] = useState<InstalledPlugin[]>(() => saved?.plugins ?? [])
  const [enteringNodeIds, setEnteringNodeIds] = useState<string[]>([])
  const [generationStatus, setGenerationStatus] = useState<Record<string, ImageGenerationStatus>>({})

  const frame = useRef<HTMLDivElement>(null)
  const coverInput = useRef<HTMLInputElement>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const trashDialog = useRef<HTMLDialogElement>(null)
  const newFolderDialog = useRef<HTMLDialogElement>(null)
  const assetPreview = useRef<HTMLDialogElement>(null)
  const pendingAssets = useRef(new Set<string>())
  const latestProjects = useRef(projects)
  const lastResize = useRef<symbol | undefined>(undefined)
  const canvasHistories = useRef(new Map<string, CanvasHistory>())
  const pendingCovers = useRef(new Map<string, LocalImage>())
  const generationJobs = useRef(new Map<string, AbortController>())
  const coverTarget = useRef<string>(null)
  const uploadTarget = useRef<CanvasUpload>(null)
  const currentCanvasId = useRef(activeId)
  const focusTab = useRef<string | typeof assetTabFocus | null | undefined>(undefined)
  const nextId = useRef(saved?.nextId ?? 1)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const snapshot = useMemo<WorkspaceData>(() => ({
    projects, activeId, openIds, assetTab, imageAssets, promptAssets, folderId, filter, views,
    minimapOpen, showConnections, snapToGrid, preferences, plugins, nextId: nextId.current,
  }), [projects, activeId, openIds, assetTab, imageAssets, promptAssets, folderId, filter,
    views, minimapOpen, showConnections, snapToGrid, preferences, plugins])
  const { failure: saveFailure, missingImages, queue, waitForSave, isConflicted } = useWorkspaceAutosave(storage, snapshot)
  const pendingView = useRef<{ id: string; viewport: CanvasViewport }>(undefined)
  const canSafelyReload = () => mountedRef.current && !pendingView.current && !queue.dirty() && !isUserActivelyEditing()
  function reloadIfSafe() {
    const revision = queue.revision()
    return onReloadWorkspace(() => revision === queue.revision() && canSafelyReload())
  }
  useLayoutEffect(() => {
    rememberWorkspaceNavigation({ activeId, openIds, assetTab, folderId, filter })
  }, [activeId, openIds, assetTab, folderId, filter])
  const collection = useMemo(() => collectAssets(imageAssets, promptAssets), [imageAssets, promptAssets])
  const imageModels = useImageModels()
  const defaultImageDraft = imageDraftDefaults(preferences, imageModels.find(({ key }) => key === preferences.imageModel))

  const active = projects.find((item): item is CanvasProject => item.id === activeId && item.type === 'canvas')
  const folder = projects.find((item) => item.id === folderId)
  const openProjects = openIds.flatMap((id) => projects.filter((item) => item.id === id))
  const trashTarget = projects.find((item) => item.id === trashId)
  const assetsActive = assetTab?.active === true

  const setProjects = useCallback((update: (previous: Project[]) => Project[], change: ProjectChange = 'edit', origin: 'user' | 'sync' = 'user') => {
    const previous = latestProjects.current
    const result = update(previous)
    if (result === previous) return
    if (change === 'edit') lastResize.current = undefined
    if (change === 'edit' && origin === 'user') queue.markEdited()
    const next = change === 'edit' ? recordProjectEdits(previous, result, Date.now()) : result
    latestProjects.current = next
    setProjectState(next)
  }, [queue])

  useEffect(() => {
    const pending = pendingCovers.current
    return () => pending.clear()
  }, [])

  useEffect(() => {
    const input = uploadInput.current
    const cancelUpload = () => { uploadTarget.current = null }
    input?.addEventListener('cancel', cancelUpload)
    return () => input?.removeEventListener('cancel', cancelUpload)
  }, [])

  useEffect(() => {
    const jobs = generationJobs.current
    return () => {
      jobs.forEach((controller) => controller.abort())
      jobs.clear()
    }
  }, [])

  useLayoutEffect(() => {
    const id = focusTab.current
    if (id === undefined) {
      if (assetsActive) frame.current?.querySelector('[data-action="assets-tab"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return
    }
    focusTab.current = undefined
    const selector = id === assetTabFocus ? '[data-action="assets-tab"]'
      : id ? '.project-tab[data-id="' + CSS.escape(id) + '"]' : '.home-tab'
    const tab = frame.current?.querySelector<HTMLElement>(selector)
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    tab?.focus({ preventScroll: true })
  })

  useLayoutEffect(() => {
    currentCanvasId.current = activeId
    document.title = '无限画布 · ' + (assetsActive ? '资产' : active?.name ?? '首页')
    window.scrollTo(0, 0)
  }, [activeId, active?.name, assetsActive])

  useLayoutEffect(() => {
    if (folderId) frame.current?.querySelector<HTMLElement>('#folder-crumb')?.focus()
  }, [folderId])

  useLayoutEffect(() => {
    if (asset && !assetPreview.current?.open) assetPreview.current?.showModal()
  }, [asset])

  useLayoutEffect(() => {
    if (trashTarget && !trashDialog.current?.open) trashDialog.current?.showModal()
  }, [trashTarget])

  useLayoutEffect(() => {
    const dialog = newFolderDialog.current
    if (!newFolderCanvasId || !dialog || dialog.open) return
    dialog.showModal()
    dialog.querySelector('input')?.select()
  }, [newFolderCanvasId])

  function closeMenu(restoreFocus = false) {
    if (restoreFocus) menu?.anchor.focus({ preventScroll: true })
    setMenu(null)
  }

  function toggleMenu(next: Menu) {
    setMenu((previous) => previous?.anchor === next.anchor && !('point' in next && next.point) ? null : next)
  }

  function showPage(id: string | null) {
    setMenu(null)
    setEnteringNodeIds([])
    focusTab.current = id
    setAssetTab((previous) => previous?.active ? { ...previous, active: false } : previous)
    setActiveId(id)
    if (id) setOpenIds((previous) => previous.includes(id) ? previous : [...previous, id])
    window.scrollTo(0, 0)
  }

  function openAssets(category?: AssetCategory) {
    closeMenu()
    setEnteringNodeIds([])
    setActiveId(null)
    focusTab.current = assetTabFocus
    setAssetTab((previous) => ({ active: true, category: category ?? previous?.category ?? 'all' }))
  }

  function closeAssetsTab() {
    focusTab.current = activeId
    setAssetTab(undefined)
  }

  function assetStatus(projectId: string, node: ImageNode, result = displayedImageResult(node)): ImageAssetStatus | undefined {
    if (!result) return
    const id = imageAssetId(projectId, node, result)
    return imageAssets.some((asset) => asset.id === id) ? 'saved' : assetTransfers[id]
  }

  async function addImageAsset(project: CanvasProject, node: ImageNode, result = displayedImageResult(node)) {
    if (!result) return
    const { source } = result
    const id = imageAssetId(project.id, node, result)
    if (pendingAssets.current.has(id) || imageAssets.some((asset) => asset.id === id)) return

    let storedImage: LocalImage
    if (typeof source === 'string') {
      pendingAssets.current.add(id)
      setAssetTransfers((previous) => ({ ...previous, [id]: 'saving' }))
      try {
        storedImage = localImage(await readOriginalImage(source))
      } catch {
        setAssetTransfers((previous) => ({ ...previous, [id]: 'failed' }))
        return
      } finally {
        pendingAssets.current.delete(id)
      }
      setAssetTransfers((previous) => {
        const remaining = { ...previous }
        delete remaining[id]
        return remaining
      })
    } else {
      storedImage = source
    }

    const entry: SavedImageAsset = {
      id, type: 'image', source: storedImage, name: node.name || '图片',
      project: project.name, savedAt: Date.now(),
      ...(result.size ? {
        dimensions: `${result.size.width} × ${result.size.height}`,
        ratio: Math.max(0.5, Math.min(2, result.size.width / result.size.height)),
      } : {}),
    }
    queue.markEdited()
    setImageAssets((previous) => previous.some((asset) => asset.id === id) ? previous : [entry, ...previous])
  }

  async function uploadAssetImages(files: File[]) {
    const decoded = await Promise.all(files.map(readImageFile))
    const savedAt = Date.now()
    const entries: SavedImageAsset[] = []
    for (const image of decoded) {
      if (!image) continue
      const title = image.name.replace(/\.[^.]+$/, '') || '图片'
      entries.push({
        id: 'image:' + image.source.id, type: 'image', source: image.source,
        name: title, project: '本地上传', cat: '本地照片', tags: [], savedAt,
        dimensions: `${image.size.width} × ${image.size.height}`,
        ratio: Math.max(0.5, Math.min(2, image.size.width / image.size.height)),
      })
    }
    if (!entries.length) {
      alert('图片无法读取或含不支持的 SVG 内容，请尝试 PNG 或 JPEG。')
      return 0
    }
    queue.markEdited()
    setImageAssets((previous) => [...entries, ...previous])
    if (entries.length < files.length) alert('部分图片无法读取，已添加其余图片。')
    return entries.length
  }

  function deleteAsset(asset: LibraryAsset) {
    queue.markEdited()
    if (asset.type === 'prompt') {
      setPromptAssets((previous) => previous.filter(({ id }) => id !== asset.id))
    } else {
      // The workspace save keeps a Blob while any canvas or asset still references its ID.
      setImageAssets((previous) => previous.filter(({ id }) => id !== asset.id))
    }
  }

  function isPromptSaved(projectId: string, node: ImageNode | MediaNode, assets = promptAssets) {
    const content = promptAssetContent(node)
    return assets.some((asset) => asset.projectId === projectId && asset.nodeId === node.id && asset.content === content)
  }

  function addPromptAsset(project: CanvasProject, node: ImageNode | MediaNode) {
    const content = promptAssetContent(node)
    if (!content?.trim() || isPromptSaved(project.id, node)) return
    const entry: SavedPromptAsset = {
      id: uniqueId(), type: 'prompt', content, name: node.name || ('capability' in node ? 'Text' : project.name),
      project: project.name, projectId: project.id, nodeId: node.id, savedAt: Date.now(),
    }
    queue.markEdited()
    setPromptAssets((previous) => isPromptSaved(project.id, node, previous) ? previous : [entry, ...previous])
  }

  function createLibraryPrompt(name: string, content: string) {
    const entry: SavedPromptAsset = {
      id: uniqueId(), type: 'prompt', content, name,
      project: '我的创作', group: '我的创作', tags: ['自定义'],
      projectId: '', nodeId: '', savedAt: Date.now(),
    }
    queue.markEdited()
    setPromptAssets((previous) => [entry, ...previous])
    return entry
  }

  function updateLibraryPrompt(id: string, name: string, content: string) {
    queue.markEdited()
    setPromptAssets((previous) => previous.map((asset) => asset.id === id ? { ...asset, name, content } : asset))
  }

  function closeTab(id: string) {
    const index = openIds.indexOf(id)
    if (index < 0) return
    const remaining = openIds.filter((tab) => tab !== id)
    const neighbor = remaining[index] ?? remaining[index - 1] ?? null
    setOpenIds(remaining)
    if (activeId === id) {
      setActiveId(neighbor)
      setMenu(null)
      setEnteringNodeIds([])
    }
    focusTab.current = assetsActive ? assetTabFocus : neighbor
  }

  const updateProject = useCallback((id: string, update: (item: Project) => Project, change?: ProjectChange, origin: 'user' | 'sync' = 'user') => {
    setProjects((previous) => {
      const index = previous.findIndex((project) => project.id === id)
      if (index < 0) return previous
      const next = update(previous[index])
      return next === previous[index] ? previous : previous.toSpliced(index, 1, next)
    }, change, origin)
  }, [setProjects])

  const updateCanvas = useCallback((id: string, update: (item: CanvasProject) => CanvasProject, change?: ProjectChange, origin: 'user' | 'sync' = 'user') => {
    updateProject(id, (item) => item.type === 'canvas' ? update(item) : item, change, origin)
  }, [updateProject])

  function createCanvas() {
    const id = 'new-' + nextId.current++
    const item: CanvasProject = { id, name: '未命名画布', type: 'canvas', folder: folderId ?? undefined }
    setProjects((previous) => [item, ...previous])
    if (filter === 'trash' || filter === 'folders') setFilter('recent')
    showPage(id)
  }

  function openProject(item: Project) {
    closeMenu()
    if (item.type === 'folder') setFolderId(item.id)
    else showPage(item.id)
  }

  function showCardMenu(item: Project, anchor: HTMLButtonElement, event: MouseEvent<HTMLElement>) {
    const point = event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : undefined
    const pointer = 'pointerType' in event.nativeEvent ? event.nativeEvent.pointerType : undefined
    const tracksPointer = pointer === 'mouse' ||
      (!pointer && (event.detail > 0 || event.button === 2) && matchMedia('(hover: hover)').matches)
    toggleMenu({ kind: 'card', anchor, id: item.id, point, tracksPointer })
  }

  async function changeCover(id: string, file: File) {
    const cover = localImage(file)
    pendingCovers.current.set(id, cover)
    const decoded = await readImageFile(file)
    const latest = pendingCovers.current.get(id) === cover
    if (latest) pendingCovers.current.delete(id)
    const item = latestProjects.current.find((project) => project.id === id)
    const available = item?.type === 'canvas' && !isInTrash(latestProjects.current, item)
    if (!decoded || !latest || !available) {
      if (!decoded && latest && available) alert('图片无法读取或含不支持的 SVG 内容，请尝试 PNG 或 JPEG。')
      return
    }
    updateCanvas(id, (canvas) => ({ ...canvas, cover: decoded.source, coverGenerationOrder: canvas.lastImageGeneration ?? 0 }))
  }

  function runCommand(command: ProjectCommand, item: Project) {
    closeMenu(command === 'trash-item' || command === 'permanent-delete' || command === 'change-cover')
    switch (command) {
      case 'open':
        openProject(item)
        break
      case 'rename':
        setRenaming(item.id)
        break
      case 'change-cover':
        coverTarget.current = item.id
        if (coverInput.current) {
          coverInput.current.value = ''
          coverInput.current.click()
        }
        break
      case 'duplicate': {
        if (item.type !== 'canvas') break
        const copy = { ...item, id: 'new-' + nextId.current++, name: item.name + ' 副本',
          imageNodes: item.imageNodes?.map(node => ({ ...node, pendingTask: undefined })) }
        setProjects((previous) => {
          const index = previous.findIndex((project) => project.id === item.id)
          return previous.toSpliced(index + 1, 0, copy)
        })
        break
      }
      case 'trash-item':
      case 'permanent-delete':
        setTrashId(item.id)
        break
      case 'restore':
        updateProject(item.id, (project) => ({ ...project, trashed: false }))
        break
    }
  }

  function moveProject(item: Project, destination?: string) {
    const current = latestProjects.current
    const canvas = current.find((project) => project.id === item.id)
    if (canvas?.type !== 'canvas' || isInTrash(current, canvas) || canvas.folder === destination) return false
    if (item.type !== 'canvas' || item.folder !== canvas.folder) return false
    if (destination !== undefined) {
      const folder = current.find((project) => project.id === destination)
      if (folder?.type !== 'folder' || folder.trashed) return false
    }
    closeMenu()
    updateCanvas(canvas.id, (project) => ({ ...project, folder: destination }))
    return true
  }

  function openNewFolder(item: Project) {
    closeMenu(true)
    setNewFolderCanvasId(item.id)
  }

  function createFolderAndMove(name: string) {
    const previous = latestProjects.current
    const canvas = previous.find((project) => project.id === newFolderCanvasId)
    if (canvas?.type !== 'canvas' || isInTrash(previous, canvas)) return
    const folder: FolderProject = { id: 'new-' + nextId.current++, name, type: 'folder' }
    setProjects((items) => [folder, ...items.map((item) => item.id === canvas.id ? { ...canvas, folder: folder.id } : item)])
  }

  function confirmTrash() {
    if (!trashTarget) return
    const { id, trashed } = trashTarget
    const belongsToTarget = (project: Project) => project.id === id || (project.type === 'canvas' && project.folder === id)
    const affected = projects.filter(belongsToTarget)
    const jobsToCancel: [string, string][] = []
    for (const project of affected) {
      if (project.type !== 'canvas') continue
      for (const node of project.imageNodes ?? []) {
        if (generationJobs.current.has(generationJobKey(project.id, node.id))) jobsToCancel.push([project.id, node.id])
      }
    }
    flushSync(() => {
      if (trashed) {
        affected.forEach((item) => {
          pendingCovers.current.delete(item.id)
          canvasHistories.current.delete(item.id)
        })
        setProjects((previous) => previous.filter((project) => !belongsToTarget(project)))
      } else setProjects((previous) => previous.map((project) => {
        if (!belongsToTarget(project)) return project
        const cleared = project.type === 'canvas' && project.imageNodes?.some((node) => node.pendingTask)
          ? { ...project, imageNodes: project.imageNodes.map((node) => node.pendingTask ? { ...node, pendingTask: undefined } : node) }
          : project
        return project.id === id ? { ...cleared, trashed: true } : cleared
      }))
    })
    for (const [projectId, nodeId] of jobsToCancel) cancelNodeJob(projectId, nodeId)
    const excluded = new Set(affected.map((project) => project.id))
    setOpenIds((previous) => previous.filter((tab) => !excluded.has(tab)))
    if (activeId && excluded.has(activeId)) showPage(null)
  }

  function setView(group: ViewGroup, mode: ViewMode) {
    setViews((previous) => ({ ...previous, [group]: mode }))
  }

  function changePreferences(next: PreferencesState) {
    if (next === latestPreferences.current) return
    queue.markEdited()
    setPreferences(next)
  }

  async function importPreferences(next: PreferencesState) {
    await waitForSave()
    const previous = latestPreferences.current
    flushSync(() => setPreferences(next))
    try {
      await waitForSave()
    } catch (error) {
      flushSync(() => setPreferences(current => current === next ? previous : current))
      // Replace the failed import in the retry queue before returning to the dialog.
      try { await waitForSave() } catch { /* The storage warning remains visible. */ }
      throw error
    }
  }

  // Keep camera gestures out of the workspace render, storage and task-observer loops.
  // Merge only the camera into the latest project, never a snapshot from gesture start.
  const viewTimer = useRef<number>(undefined)
  const commitView = useCallback(() => {
    clearTimeout(viewTimer.current)
    const pending = pendingView.current
    if (!pending) return
    pendingView.current = undefined
    updateCanvas(pending.id, item => ({ ...item, viewport: pending.viewport }), 'metadata')
  }, [updateCanvas])
  const onViewport = useCallback((viewport: CanvasViewport) => {
    if (!activeId) return
    pendingView.current = { id: activeId, viewport }
    clearTimeout(viewTimer.current)
    viewTimer.current = window.setTimeout(commitView, 150)
  }, [activeId, commitView])

  useLayoutEffect(() => {
    // Capture before the autosave queue handles page exit or a hidden tab.
    function flush() { if (pendingView.current) flushSync(commitView) }
    function visibility() { if (document.hidden) flush() }
    window.addEventListener('beforeunload', flush, true)
    window.addEventListener('pagehide', flush, true)
    document.addEventListener('visibilitychange', visibility, true)
    return () => {
      window.removeEventListener('beforeunload', flush, true)
      window.removeEventListener('pagehide', flush, true)
      document.removeEventListener('visibilitychange', visibility, true)
      commitView()
    }
  }, [activeId, commitView])

  function updateImageNode(id: string, update: (node: ImageNode) => ImageNode, change?: 'settings' | 'metadata') {
    if (!activeId) return
    updateCanvas(activeId, item => updateCanvasImageNode(item, id, update, change), change === 'metadata' ? 'metadata' : 'edit')
  }

  function moveCanvasNodes(positions: CanvasNodePositions) {
    if (activeId) updateCanvas(activeId, (item) => repositionCanvasNodes(item, positions))
  }

  function updateMediaNode(id: string, values: Partial<MediaNode>, resizeGroup?: symbol) {
    if (!activeId) return
    if (values.prompt !== undefined && generationJobs.current.has(generationJobKey(activeId, id))) cancelNodeJob(activeId, id)
    const update = (item: CanvasProject): CanvasProject => ({
      ...item,
      mediaNodes: item.mediaNodes?.map((node) => node.id === id ? { ...node, ...values } : node),
    })
    if (values.size && (!resizeGroup || lastResize.current !== resizeGroup)) editCanvasGraph(update)
    else updateCanvas(activeId, update)
    lastResize.current = resizeGroup
  }

  function readCanvas(id = activeId) {
    return latestProjects.current.find((item): item is CanvasProject => item.id === id && item.type === 'canvas')
  }

  async function runPlugin(plugin: InstalledPlugin, signal: AbortSignal) {
    const project = readCanvas()
    if (!project || assetsActive || isInTrash(latestProjects.current, project)) throw new Error('请先打开一张画布。')
    const canvas: PluginCanvas = {
      name: project.name, center: viewportNodeCenter(pendingView.current?.id === project.id ? pendingView.current.viewport : project.viewport),
      nodes: [
        ...(project.imageNodes ?? []).map(node => ({
          id: node.id, name: node.name || '图片', type: '图片' as const, x: node.x, y: node.y, ...imageNodeDimensions(node),
        })),
        ...(project.mediaNodes ?? []).map(node => ({
          id: node.id, name: node.name || (node.capability === '文本' ? 'Text' : node.capability), type: node.capability,
          x: node.x, y: node.y, ...mediaNodeDimensions(node), text: node.capability === '文本' ? node.prompt : undefined,
        })),
      ],
    }
    const actions = await executePlugin(plugin, canvas, signal)
    signal.throwIfAborted()
    const latest = readCanvas(project.id)
    if (currentCanvasId.current !== project.id || !latest || isInTrash(latestProjects.current, latest) ||
        latest.imageNodes !== project.imageNodes || latest.mediaNodes !== project.mediaNodes) {
      throw new Error('画布已发生变化，请重新运行插件。')
    }
    const positions = new Map<string, CanvasPoint>()
    const additions: MediaNode[] = []
    for (const action of actions) {
      if (action.type === 'moveNode') positions.set(action.id, { x: action.x, y: action.y })
      else additions.push({ ...createTextNode(action), name: action.name, prompt: action.text })
    }
    const next = flushSync(() => editCanvasGraph(item => {
      const moved = positions.size ? repositionCanvasNodes(item, positions) : item
      return additions.length ? { ...moved, mediaNodes: [...(moved.mediaNodes ?? []), ...additions] } : moved
    }, project.id))
    if (!next) return '运行完成，画布没有变化。'
    if (additions.length) animateNewCards(project.id, additions.map(node => node.id))
    await waitForSave()
    return `「${plugin.name}」运行完成。修改可撤销。`
  }

  function recordCanvasUndo(id: string, graph: CanvasGraph) {
    lastResize.current = undefined
    const history = canvasHistories.current.get(id) ?? { undo: [], redo: [] }
    history.undo.push(graph)
    if (history.undo.length > canvasHistoryLimit) history.undo.shift()
    history.redo.length = 0
    canvasHistories.current.set(id, history)
  }

  function editCanvasGraph(edit: (project: CanvasProject) => CanvasProject, projectId = activeId) {
    const current = readCanvas(projectId)
    if (!current) return
    const next = edit(current)
    if (next === current) return
    recordCanvasUndo(current.id, canvasGraph(current))
    updateCanvas(current.id, () => next)
    return next
  }

  function finishMoveCanvasNodes(origins: CanvasNodePositions) {
    const current = readCanvas()
    if (!current) return
    const graph = canvasGraph(current)
    const beforeMove = repositionCanvasNodes(graph, origins)
    if (beforeMove !== graph) recordCanvasUndo(current.id, beforeMove)
  }

  function applyCanvasHistory(direction: CanvasHistoryDirection) {
    const current = readCanvas()
    if (!current) return
    const history = canvasHistories.current.get(current.id)
    const graph = history?.[direction].pop()
    if (!history || !graph) return
    history[direction === 'undo' ? 'redo' : 'undo'].push(canvasGraph(current))
    const next = restoreCanvasGraph(current, graph)
    const remaining = new Set([...(next.imageNodes ?? []), ...(next.mediaNodes ?? [])].map(({ id }) => id))
    const removedIds = [...(current.imageNodes ?? []), ...(current.mediaNodes ?? [])]
      .filter(({ id }) => !remaining.has(id))
      .map(({ id }) => id)
    flushSync(() => updateCanvas(current.id, () => next))
    for (const id of removedIds) cancelNodeJob(current.id, id)
    return next
  }

  // Restore observers only; a page reload must never submit a second paid job.
  useEffect(() => {
    const pending = new Set<string>()
    for (const project of latestProjects.current) {
      if (project.type !== 'canvas' || isInTrash(latestProjects.current, project)) continue
      for (const node of project.imageNodes ?? []) if (node.pendingTask) pending.add(node.pendingTask.id)
    }
    void restoreRequestLogs(pending)
  }, [])

  useEffect(() => {
    for (const project of latestProjects.current) {
      if (project.type !== 'canvas' || isInTrash(latestProjects.current, project)) continue
      for (const node of project.imageNodes ?? []) {
        if (!node.pendingTask || generationJobs.current.has(generationJobKey(project.id, node.id))) continue
        const controller = new AbortController()
        generationJobs.current.set(generationJobKey(project.id, node.id), controller)
        void observeImageTask(project.id, node.id, node.pendingTask, controller)
      }
    }
  }, [projects])

  async function observeImageTask(projectId: string, id: string, task: NonNullable<ImageNode['pendingTask']>, controller: AbortController) {
    const jobKey = generationJobKey(projectId, id)
    const address = task.endpoint + '/' + task.id
    const { signal } = controller
    const upstreamIds = new Set(task.settings.upstreamReferences.map(ref => ref.id))
    const status = (next: ImageGenerationStatus) => {
      if (!signal.aborted) setGenerationStatus(previous => ({ ...previous, [jobKey]: next }))
    }
    try {
      await observeWithCrossTabLock(
        task.id,
        signal,
        () => status({ running: true, upstreamIds, message: '任务正在另一个标签页中同步…' }),
        () => {
          void (async () => {
            if (await reloadIfSafe()) return
            status({ running: false, message: '任务已在另一个标签页完成，为保留当前页编辑未自动刷新，请处理后刷新查看。' })
          })()
        },
        async () => {
          if (storage && await storage.isStale()) {
            if (canSafelyReload()) {
              status({ running: true, upstreamIds, message: '正在同步最新工作区…' })
              if (await reloadIfSafe()) return
            }
            status({ running: false, message: '另一个标签页已更新此工作区，为保留当前页编辑，已暂停任务同步，请处理后刷新。' })
            return
          }
          // Keep the original slot even when its blob is missing. Only failed reads of
          // files currently advertised by the service count towards the retry limit.
          const slots = new Map<number, LocalImage>()
          // Offscreen cards have no <img> to measure. Reuse the decode already
          // performed on delivery so their bounds and wire anchors stay correct.
          const deliveredSizes = new Map<string, ImageSize>()
          const readFailures = new Map<number, number>()
          const original = readCanvas(projectId)?.imageNodes?.find(node => node.id === id)
          const stored = original?.resultBatches?.find(batch => batch.taskId === task.id)
          for (const source of stored?.results ?? []) {
            if (typeof source === 'string' || !source.id.startsWith(task.id + '-')) continue
            const index = Number(source.id.slice(task.id.length + 1))
            if (Number.isSafeInteger(index) && index >= 0) slots.set(index, source)
          }
          let pendingCleanup: Promise<void> | undefined
          const cancel = () => {
            if (signal.reason !== 'cancel') return
            pendingCleanup = (async () => {
              if (storage) {
                try { await waitForSave() } catch { return }
              }
              if (isConflicted()) return
              failRequest(task.id, signal.reason, true)
              notifyTaskFinished(task.id)
              await canvasRequest(address, { method: 'DELETE', headers: taskHeaders }).catch(() => {})
            })()
          }
          signal.addEventListener('abort', cancel, { once: true })
          const pause = () => new Promise<void>(resolve => {
            if (signal.aborted) return resolve()
            const timer = window.setTimeout(() => { signal.removeEventListener('abort', done); resolve() }, 1000)
            function done() { window.clearTimeout(timer); resolve() }
            signal.addEventListener('abort', done, { once: true })
          })
          let missing = 0
          let lost = false
          let published = ''
          let logged = ''
          let recovered = false
          let nextRecovery = 0
          let actionBusy = false
          let recoveryError = ''
          const stop = async () => {
            if (signal.aborted || actionBusy) return
            const cleanup = (async () => {
              const node = readCanvas(projectId)?.imageNodes?.find(item => item.id === id)
              const count = node?.resultBatches?.find(batch => batch.taskId === task.id)?.results.filter(image => !isMissingImage(image)).length ?? 0
              const keepFiles = readFailures.size > 0
              const message = keepFiles ? '已结束等待，未能读取的图片仍保留在后台。'
                : count ? '已结束等待，已收到的图片仍保留在卡片中。' : '已结束等待，渠道已受理的任务仍可能执行。'
              flushSync(() => updateCanvas(projectId, canvas => ({ ...canvas, imageNodes: canvas.imageNodes?.map(node =>
                node.id === id && node.pendingTask?.id === task.id ? { ...node, pendingTask: undefined, generationNotice: message } : node) }), 'edit', 'sync'))
              generationJobs.current.delete(jobKey)
              setGenerationStatus(previous => ({ ...previous, [jobKey]: { running: false, message } }))
              void updateRequest(task.id, { status: count ? 'partial' : 'cancelled', issue: message, finishedAt: Date.now() })
              // Keep the journal available if the workspace could not commit the received images.
              if (storage) {
                try { await waitForSave() } catch { return }
              }
              if (isConflicted()) return
              notifyTaskFinished(task.id)
              if (keepFiles) return
              await canvasRequest(address, { method: 'DELETE', headers: taskHeaders }).catch(() => {})
            })()
            pendingCleanup = cleanup
            controller.abort('stop')
            await cleanup
          }
          const resume = async (state: TaskState) => {
            if (actionBusy || signal.aborted) return
            actionBusy = true
            recoveryError = ''
            status({ running: true, upstreamIds, message: '正在提交剩余图片…' })
            try { await continueImageTask(task, state, signal) }
            catch (error) { recoveryError = error instanceof Error ? error.message : '暂时无法继续生成。' }
            finally { actionBusy = false }
          }
          const retryRecover = async (state: TaskState) => {
            if (actionBusy || signal.aborted) return
            actionBusy = true
            recoveryError = ''
            nextRecovery = Date.now() + 15_000
            status({ running: true, upstreamIds, message: '正在恢复任务…' })
            try { await recoverImageTask(task, state, signal) }
            catch (error) { recoveryError = error instanceof Error ? error.message : '暂时无法恢复任务。' }
            finally { actionBusy = false }
          }
          try {
            status({ running: true, upstreamIds, message: '正在生成图片…' })
            while (!signal.aborted) {
              if (isConflicted()) {
                status({ running: false, message: '另一个标签页已保存新版工作区，已暂停本页任务同步。' })
                return
              }
              let state: TaskState
              try {
                const response = await canvasRequest(address, { headers: taskHeaders, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
                if (response.status === 401) throw new Error(pairingHint)
                if (response.status === 404 && ++missing >= 3) {
                  lost = Boolean(task.asyncModel)
                  state = task.asyncModel
                    ? { status: 'paused', images: [], issue: '未找到本机任务记录，请核对渠道记录，已停止自动提交。' }
                    : { status: 'failed', images: [], issue: '后台没有找到此任务，请重新生成。' }
                } else {
                  if (!response.ok) throw new Error()
                  state = await response.json()
                  if (!Array.isArray(state.images)) throw new Error()
                  missing = 0
                }
                const advertised = new Set(state.images.map(item => item.index))
                for (const index of readFailures.keys()) {
                  if (!advertised.has(index)) readFailures.delete(index)
                }
                for (const item of state.images) {
                  const previous = slots.get(item.index)
                  if (previous && !isMissingImage(previous)) continue
                  const attempts = readFailures.get(item.index) ?? 0
                  if (attempts >= taskImageReadLimit) continue
                  if (task.asyncModel && item.url && !item.mime && !navigator.onLine) throw new Error('等待网络恢复…')
                  if (recovered && state.status !== 'recovering' && state.status !== 'paused') {
                    status({ running: true, upstreamIds, message: '正在取回图片…' })
                  }
                  const image = await taskImage(task.endpoint, task.id, item, signal).catch(() => {
                    signal.throwIfAborted()
                    return undefined
                  })
                  const imageId = task.id + '-' + item.index
                  if (!image || !(await isUsableTaskImage(image, signal, size => deliveredSizes.set(imageId, size)))) {
                    readFailures.set(item.index, attempts + 1)
                    continue
                  }
                  slots.set(item.index, { id: imageId, blob: image })
                  readFailures.delete(item.index)
                }
              } catch (error) {
                if (signal.aborted) return
                const reason = error instanceof Error && error.message === pairingHint ? pairingHint : !navigator.onLine ? '等待网络恢复…' : '等待重新连接生图任务…'
                if (logged !== 'reconnecting') {
                  logged = 'reconnecting'
                  void updateRequest(task.id, { status: 'recovering', issue: reason })
                }
                status({ running: true, upstreamIds, message: reason,
                  recovery: task.asyncModel ? { label: '等待恢复', stop } : undefined })
                await pause()
                continue
              }
              signal.throwIfAborted()
              // Recovery and explicit continuation take priority until the service is done.
              // File retries must never change the remote status or submit another generation.
              const terminal = state.status === 'completed' || state.status === 'partial' || state.status === 'failed'
              const retrying = terminal && readFailures.size > 0
              const retryPaused = retrying && [...readFailures.values()].every(attempts => attempts >= taskImageReadLimit)
              const displayStatus = retrying ? (retryPaused ? 'paused' : 'saving') : state.status
              const done = terminal && !retrying
              const waiting = !done && state.status !== 'running'
              if (terminal || !waiting) recoveryError = ''
              if (state.status === 'recovering') recovered = true
              const ordered = [...slots].sort(([a], [b]) => a - b)
              const received = ordered.filter(([, image]) => !isMissingImage(image))
              const count = received.length
              const quantity = count + (state.mode === 'layers' ? ' 个图层' : ' 张')
              const credentialsNeeded = state.calls?.some(call => call.reconnecting && (call.http === 401 || call.http === 403))
              const waitingMessage = retrying
                ? retryPaused ? '部分图片无法读取，已保留后台任务。' : '部分图片无法读取，正在重试…'
                : recoveryError || (state.status === 'recovering' && !navigator.onLine ? '等待网络恢复…'
                : credentialsNeeded ? '请检查原渠道的 API Key 和访问权限。' : state.issue)
              const message = waiting ? waitingMessage
                : done && !count ? '生成失败，' + (state.issue || '渠道未返回可用图片。')
                : state.status === 'partial' || (state.status === 'failed' && count) ? '部分完成，收到 ' + quantity + '。' + state.issue
                : state.status === 'completed' && state.mode === 'layers' ? '拆层已完成，共 ' + quantity
                : done ? recovered ? '任务已恢复，收到 ' + quantity : ''
                : (!count && runningTaskStatus(state.calls)) || '生成中，已收到 ' + quantity
              const revision = displayStatus + ':' + received.map(([index]) => index).join(',')
              const logRevision = revision + JSON.stringify(state.calls) + (waiting ? waitingMessage : '')
              if (logRevision !== logged) {
                logged = logRevision
                const formats = received.map(([, image]) => image.blob.type)
                void updateRequest(task.id, { status: displayStatus, ...(state.calls ? { calls: state.calls } : {}), issue: waiting ? waitingMessage : state.issue,
                  formats, finishedAt: done ? Date.now() : undefined })
              }
              if (revision !== published && (count || done)) {
                const repaired = new Map(received.map(([, image]) => [image.id, image]))
                const commit = () => {
                  setProjects(previous => {
                    const index = previous.findIndex(item => item.id === projectId && item.type === 'canvas')
                    let nextProjects = previous
                    if (index >= 0) {
                      const canvas = previous[index] as CanvasProject
                      const node = canvas.imageNodes?.find(image => image.id === id)
                      if (node?.pendingTask?.id === task.id) {
                        const batches = imageResultBatches(node)
                        const existing = batches.find(batch => batch.taskId === task.id)
                        const results = (done ? received : ordered).map(([, image]) => image)
                        const order = existing?.order ?? Math.max(canvas.lastImageGeneration ?? 0, ...batches.map(batch => batch.order)) + 1
                        const batch = { ...existing, taskId: task.id, order, settings: task.settings, ratio: task.settings.ratio, results }
                        // Earlier parallel calls may finish later. Preserve a chosen main image by identity.
                        if (existing && existing.mainIndex !== undefined) {
                          const old = existing.results[existing.mainIndex]
                          const mainIdx = results.findIndex(value => typeof old !== 'string' && value.id === old?.id)
                          batch.mainIndex = Math.max(0, mainIdx)
                        }
                        if (existing?.sizes || deliveredSizes.size) {
                          const oldSizes = new Map(existing?.results.map((image, idx) =>
                            [typeof image === 'string' ? image : image.id, existing.sizes?.[idx]]))
                          batch.sizes = Object.fromEntries(results.flatMap((image, idx) => {
                            const size = deliveredSizes.get(image.id) ?? oldSizes.get(image.id)
                            return size ? [[idx, size]] : []
                          }))
                        }
                        const firstBatch = !existing && count > 0
                        const updated = { ...node, pendingTask: done ? undefined : task, generationNotice: done ? message : undefined,
                          ...(count ? { results: undefined, resultIndex: undefined, generationOrder: order,
                            resultBatches: existing ? batches.map(item => item === existing ? batch : item) : [batch, ...batches],
                            activeResultBatch: firstBatch && activeImageBatch(node)?.order === task.startingBatch ? order : node.activeResultBatch } : {}) }
                        const nextCanvas: CanvasProject = { ...canvas, lastImageGeneration: firstBatch ? order : canvas.lastImageGeneration,
                          imageNodes: canvas.imageNodes?.map(image => image === node ? updated : image) }
                        nextProjects = previous.toSpliced(index, 1, nextCanvas)
                      }
                    }
                    // Also repair any matching missing-image placeholders on other cards, batches, covers, or references.
                    return storage?.initialMissingImages ? replaceProjectMissingImages(nextProjects, repaired) : nextProjects
                  }, 'edit', 'sync')
                  if (storage?.initialMissingImages && repaired.size) {
                    setImageAssets(previous => replaceAssetMissingImages(previous, repaired))
                  }
                }
                if (done) flushSync(commit)
                else commit()
                published = revision
              }
              if (retryPaused) {
                // Retry the existing task's files only. Never resubmit generation or spin forever.
                await new Promise<void>(resolve => {
                  const retry = () => {
                    signal.removeEventListener('abort', retry)
                    readFailures.clear()
                    resolve()
                  }
                  signal.addEventListener('abort', retry, { once: true })
                  status({ running: true, upstreamIds, message, recovery: {
                    label: '已暂停', stop, resume: retry, resumeLabel: '重新取图', resumeTitle: '只重取未保存的图片，不会重新生成',
                  } })
                })
                continue
              }
              if (waiting) {
                if (!actionBusy) status({ running: true, upstreamIds, message, recovery: {
                  label: displayStatus === 'saving' ? '正在保存' : displayStatus === 'paused' ? '已暂停' : '等待恢复', stop,
                  ...(state.status === 'paused' && state.remaining
                    ? { resume: () => void resume(state) }
                    : state.status === 'recovering' && credentialsNeeded
                      ? { resume: () => void retryRecover(state), resumeLabel: '重试恢复', resumeTitle: '使用当前渠道密钥重新查询原任务进度，不会重新生图' }
                      : {}),
                } })
                const canAutoRecover = !credentialsNeeded ||
                  await shouldAutoRecoverCredentials(task.id, state.calls, currentChannelKey(task))
                if (state.status === 'recovering' && navigator.onLine && canAutoRecover && Date.now() >= nextRecovery) {
                  nextRecovery = Date.now() + 15_000
                  recoveryError = ''
                  status({ running: true, upstreamIds, message: '正在恢复任务…' })
                  try { await recoverImageTask(task, state, signal) }
                  catch (error) { recoveryError = error instanceof Error ? error.message : '等待网络恢复…' }
                }
              } else status(done ? { running: false, completed: count ? true : undefined, message } : { running: true, upstreamIds, message })
              if (done) {
                if (storage) {
                  try {
                    await waitForSave()
                  } catch {
                    status({ running: true, upstreamIds, message: '正在重试保存结果，图片仍保留在后台。' })
                    if (!await queue.waitForRetry(signal)) {
                      status({ running: false, message: '工作区未保存，图片仍保留在后台。' })
                      return
                    }
                    status({ running: false, completed: count ? true : undefined, message })
                  }
                  if (!signal.aborted && !isConflicted()) {
                    notifyTaskFinished(task.id)
                    await canvasRequest(address, { method: 'DELETE', headers: taskHeaders, signal }).catch(() => {})
                  }
                }
                return
              }
              if (lost) {
                await new Promise<void>(resolve => {
                  if (signal.aborted) resolve()
                  else signal.addEventListener('abort', () => resolve(), { once: true })
                })
                return
              }
              await pause()
            }
          } finally {
            signal.removeEventListener('abort', cancel)
            if (pendingCleanup) await pendingCleanup
          }
        },
      )
    } catch (error) {
      if (!signal.aborted) failRequest(task.id, error)
      status({ running: false, message: error instanceof Error ? error.message : '无法保存任务结果。' })
    } finally {
      if (generationJobs.current.get(jobKey) === controller) generationJobs.current.delete(jobKey)
    }
  }

  async function generateImageNode(id: string, model: ImageModelOption, settings: ImageBatchSettings, inputs: TextGenerationDraft) {
    const projectId = activeId
    const canvas = readCanvas(projectId)
    const source = canvas?.imageNodes?.find(node => node.id === id && !node.uploadedSize)
    if (!projectId || !canvas || !source || source.pendingTask) return
    const jobKey = generationJobKey(projectId, id)
    if (generationJobs.current.has(jobKey)) return
    const controller = new AbortController()
    generationJobs.current.set(jobKey, controller)
    const { signal } = controller
    const upstreamIds = new Set(settings.upstreamReferences.map(ref => ref.id))
    const draft = { ...settings, ...inputs }
    const logId = beginRequest(canvas.name, model, draft)
    setGenerationStatus(previous => ({ ...previous, [jobKey]: { running: true, upstreamIds, message: '正在提交生图任务…' } }))
    try {
      const { spec, endpoint, references, asyncModel } = await prepareImageTask(model, draft, signal, Number(preferences.concurrency), logId)
      signal.throwIfAborted()
      recordParameters(logId, spec.body, spec.key, endpoint.startsWith(window.location.origin + '/') ? '本机任务服务' : '本地代理',
        spec.mode === 'layers', spec.promptHubsAsync)
      const captured = new Map<string, LocalImage>()
      inputs.references.forEach(({ source }, index) => {
        if (typeof source === 'string' && !source.startsWith('data:')) captured.set(source, localImage(references[index]))
      })
      const task = { id: spec.id, endpoint, asyncModel, startingBatch: activeImageBatch(source)?.order,
        settings: mapBatchSettingsImages(settings, ref => captured.get(typeof ref === 'string' ? ref : '') ?? ref) }
      flushSync(() => updateCanvas(projectId, canvas => ({ ...canvas, imageNodes: canvas.imageNodes?.map(node =>
        node.id === id ? { ...node, pendingTask: task, generationNotice: undefined } : node) })))
      if (storage) await waitForSave()
      signal.throwIfAborted()
      let response
      try {
        response = await canvasRequest(endpoint, { method: 'POST', headers: { ...taskHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify(spec), signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) })
      } catch {
        if (signal.reason === 'cancel') {
          void (async () => {
            if (storage) { try { await waitForSave() } catch { return } }
            if (!isConflicted()) {
              notifyTaskFinished(task.id)
              await canvasRequest(endpoint + '/' + task.id, { method: 'DELETE', headers: taskHeaders }).catch(() => {})
            }
          })()
        }
        signal.throwIfAborted()
        // The backend may already have accepted the POST. Recover by ID without submitting again.
      }
      if (response && !response.ok) {
        const detail = await response.json().catch(() => undefined)
        throw new Error(typeof detail?.error === 'string' ? detail.error : '任务提交失败（HTTP ' + response.status + '）。')
      }
      await observeImageTask(projectId, id, task, controller)
    } catch (error) {
      failRequest(logId, error, signal.aborted)
      if (!signal.aborted) {
        const message = error instanceof Error ? error.message : '生成失败，请重试。'
        updateCanvas(projectId, canvas => ({ ...canvas, imageNodes: canvas.imageNodes?.map(node =>
          node.id === id ? { ...node, pendingTask: undefined, generationNotice: message } : node) }))
        setGenerationStatus(previous => ({ ...previous, [jobKey]: { running: false, message } }))
      }
    } finally {
      if (generationJobs.current.get(jobKey) === controller) generationJobs.current.delete(jobKey)
    }
  }

  async function generateTextNode(id: string, model: ImageModelOption, draft: TextGenerationDraft, upstreamIds: ReadonlySet<string>) {
    const projectId = activeId
    const canvas = readCanvas(projectId)
    if (!projectId || !canvas?.mediaNodes?.some((node) => node.id === id && node.capability === '文本')) return
    const key = generationJobKey(projectId, id)
    if (generationJobs.current.has(key)) return
    const controller = new AbortController()
    generationJobs.current.set(key, controller)
    const status = (next: ImageGenerationStatus) => {
      if (!controller.signal.aborted) setGenerationStatus((previous) => ({ ...previous, [key]: next }))
    }
    status({ running: true, message: '正在生成文本…', upstreamIds })
    const logId = beginRequest(canvas.name, model, draft)
    try {
      const text = await generateText(model, draft, controller.signal, logId)
      controller.signal.throwIfAborted()
      const project = readCanvas(projectId)
      if (!project || isInTrash(latestProjects.current, project)) throw new Error('画布已移除。')
      updateCanvas(projectId, (item) => ({
        ...item, mediaNodes: item.mediaNodes?.map((node) => node.id === id ? { ...node, prompt: text } : node),
      }))
      void updateRequest(logId, { status: 'completed', characters: text.length, finishedAt: Date.now() })
      status({ running: false, completed: true, message: '' })
    } catch (error) {
      failRequest(logId, error, controller.signal.aborted)
      status({ running: false, message: error instanceof Error ? error.message : '文本生成失败，请重试。' })
    } finally {
      if (generationJobs.current.get(key) === controller) generationJobs.current.delete(key)
    }
  }

  function createTextNode({ x, y }: CanvasPoint): MediaNode {
    const model = preferredChannelModel('文本', preferences.textModel)
    return { id: 'media-' + nextId.current++, x, y, capability: '文本', prompt: '', modelKey: model?.key ?? '' }
  }

  function addNode(position: CanvasPoint, capability: AddNodeCapability, connection?: AddNodeConnection) {
    if (!activeId) return
    closeMenu(true)
    const textNode = capability === '文本' ? createTextNode(position) : undefined
    const id = textNode?.id ?? ('image-' + nextId.current++)
    const edges = connection ? connectionEdges(connection.origin, id) : []
    const appended = editCanvasGraph((item) => {
      let withNode: CanvasProject
      if (textNode) {
        withNode = { ...item, mediaNodes: [...(item.mediaNodes ?? []), textNode] }
      } else {
        const previous = item.lastImageSettings ?? imageGenerationSettings(defaultImageDraft)
        const settings = newImageCardSettings(previous, imageModels)
        const node = { id, ...position, generation: { ...settings, prompt: '', references: [] } }
        withNode = { ...item, imageNodes: [...(item.imageNodes ?? []), node], lastImageSettings: item.lastImageSettings ?? settings }
      }
      const connected = edges.reduce(addCanvasConnection, withNode)
      return (connected.connections?.length ?? 0) === (item.connections?.length ?? 0) + edges.length ? connected : item
    })
    if (appended) {
      animateNewCards(activeId, [id])
      connection?.onConnected(id)
    }
  }

  function animateNewCards(projectId: string, ids: string[]) {
    if (currentCanvasId.current === projectId && !reduceMotion()) {
      setEnteringNodeIds((current) => [...current, ...ids])
    }
  }

  function finishCardEntrance(id: string) {
    setEnteringNodeIds((current) => current.includes(id) ? current.filter((nodeId) => nodeId !== id) : current)
  }

  function appendImageNodes(projectId: string, nodes: ImageNode[], connections: CanvasConnection[] = []) {
    const next = editCanvasGraph((item) => {
      const withNode = { ...item, imageNodes: [...(item.imageNodes ?? []), ...nodes] }
      const connected = connections.reduce(addCanvasConnection, withNode)
      const expected = (item.connections?.length ?? 0) + connections.length
      return (connected.connections?.length ?? 0) === expected ? connected : item
    }, projectId)
    const lastNode = nodes.at(-1)
    if (next && lastNode) animateNewCards(projectId, [lastNode.id])
    return next
  }

  function addImageBeside(projectId: string, sourceId: string, source: ImageSource, sourceSize?: ImageSize, edit?: ImageEditMode) {
    const project = readCanvas(projectId)
    const node = project?.imageNodes?.find((item) => item.id === sourceId)
    if (!project || !node || isInTrash(latestProjects.current, project)) return
    const mainSize = imageNodeDimensions(node)
    const size = sourceSize ? imageCardDimensions(undefined, sourceSize) : mainSize
    const gap = 32
    const halfWidth = size.width / 2
    const { top, bottom } = cardBounds({ ...node, ...size })
    const row = [
      ...(project.imageNodes ?? []).map((image) => cardBounds({ ...image, ...imageNodeDimensions(image) })),
      ...(project.mediaNodes ?? []).map((media) => cardBounds({ ...media, ...mediaNodeDimensions(media) })),
    ].filter((card) => card.top < bottom && card.bottom > top).sort((a, b) => a.left - b.left)
    let x = node.x + mainSize.width / 2 + halfWidth + gap
    for (const card of row) {
      if (x + halfWidth + gap <= card.left) break
      if (x - halfWidth - gap < card.right) x = card.right + halfWidth + gap
    }
    const suffix = edit === 'blur' ? '高斯模糊' : '标注'
    const addition: ImageNode = {
      id: 'image-' + nextId.current++, name: edit ? (node.name || '图片') + ' · ' + suffix : node.name,
      x, y: node.y, uploadedSize: sourceSize ?? size, results: [source],
    }
    const connections: CanvasConnection[] = edit ? [{ sourceId, targetId: addition.id, kind: edit }] : []
    if (appendImageNodes(projectId, [addition], connections)) return addition
  }

  function addGridTiles(projectId: string, sourceId: string, source: ImageSource, tiles: ImageGridTile[]) {
    if (!tiles.length) return false
    const next = editCanvasGraph((item) => {
      const node = item.imageNodes?.find(({ id }) => id === sourceId)
      if (!node || displayedImageResult(node)?.source !== source || isInTrash(latestProjects.current, item)) return item

      const sourceSize = imageNodeDimensions(node)
      const columnGap = 40
      const rowGap = 32
      const cards = tiles.map((tile) => ({ ...tile, ...imageCardDimensions(undefined, tile.size) }))
      const columnStep = Math.max(...cards.map(({ width }) => width)) + columnGap
      const rowStep = Math.max(...cards.map(({ height }) => height)) + rowGap
      const firstLeft = node.x + sourceSize.width / 2 + columnGap
      const firstTop = node.y - sourceSize.height / 2
      const positions = cards.map((card) => ({
        ...card, x: firstLeft + card.column * columnStep + card.width / 2,
        y: firstTop + card.row * rowStep + card.height / 2,
      }))
      const frame = selectionFrame(positions.map((card) => cardBounds(card)))!
      const obstacles = [
        ...(item.imageNodes ?? []).map((image) => cardBounds({ ...image, ...imageNodeDimensions(image) })),
        ...(item.mediaNodes ?? []).map((media) => cardBounds({ ...media, ...mediaNodeDimensions(media) })),
      ].filter((bounds) => bounds.top < frame.bottom && bounds.bottom > frame.top).sort((a, b) => a.left - b.left)
      let offset = 0
      for (const bounds of obstacles) {
        if (frame.right + offset <= bounds.left) break
        if (frame.left + offset < bounds.right) offset = bounds.right - frame.left
      }

      const additions = positions.map(({ row, column, x, y, size, blob }): ImageNode => ({
        id: 'image-' + nextId.current++, name: `${node.name || '图片'} ${column + 1},${row + 1}`,
        x: x + offset, y, uploadedSize: size, results: [localImage(blob)],
      }))
      return {
        ...item, imageNodes: [...(item.imageNodes ?? []), ...additions],
        connections: [...(item.connections ?? []), ...additions.map(({ id }): CanvasConnection => ({
          sourceId, targetId: id, kind: 'grid-split',
        }))],
      }
    }, projectId)
    if (!next?.imageNodes) return false
    animateNewCards(projectId, next.imageNodes.slice(-tiles.length).map(({ id }) => id))
    return true
  }

  function chooseCanvasImage(position: CanvasPoint) {
    const input = uploadInput.current
    if (!activeId || !input) return
    uploadTarget.current = { projectId: activeId, position }
    input.value = ''
    closeMenu(true)
    input.click()
  }

  async function uploadCanvasImages({ projectId, position }: CanvasUpload, files: File[]) {
    const decoded = await Promise.all(files.map(readImageFile))
    const project = readCanvas(projectId)
    if (!project || isInTrash(latestProjects.current, project)) return

    let right = position.x
    const nodes: ImageNode[] = []
    for (const image of decoded) {
      if (!image) continue
      const { width } = imageCardDimensions(undefined, image.size)
      const x = nodes.length ? right + 24 + width / 2 : position.x
      nodes.push({ id: 'image-' + nextId.current++, name: image.name, x, y: position.y,
        results: [image.source], uploadedSize: image.size })
      right = x + width / 2
    }
    if (!nodes.length) {
      alert('图片无法读取或含不支持的 SVG 内容，请尝试 PNG 或 JPEG。')
      return
    }
    appendImageNodes(projectId, nodes)
    if (nodes.length < files.length) alert('部分图片无法读取，已添加其余图片。')
  }

  function cancelNodeJob(projectId: string, id: string) {
    const jobKey = generationJobKey(projectId, id)
    generationJobs.current.get(jobKey)?.abort('cancel')
    generationJobs.current.delete(jobKey)
    setGenerationStatus((previous) => {
      if (!previous[jobKey]) return previous
      const remaining = { ...previous }
      delete remaining[jobKey]
      return remaining
    })
    finishCardEntrance(id)
  }

  function deleteCanvasNodes(ids: readonly string[]) {
    const removed = new Set(ids)
    const edited = flushSync(() => editCanvasGraph((item) => {
      const imageNodes = item.imageNodes?.filter(({ id }) => !removed.has(id))
      const mediaNodes = item.mediaNodes?.filter(({ id }) => !removed.has(id))
      if (imageNodes?.length === item.imageNodes?.length && mediaNodes?.length === item.mediaNodes?.length) return item
      return {
        ...item, imageNodes, mediaNodes,
        connections: item.connections?.filter(({ sourceId, targetId }) => !removed.has(sourceId) && !removed.has(targetId)),
      }
    }))
    if (edited) {
      for (const id of removed) cancelNodeJob(edited.id, id)
    }
  }

  function connectNodes(connections: CanvasConnection[]) {
    return Boolean(editCanvasGraph((item) => connections.reduce(addCanvasConnection, item)))
  }

  function disconnectNodes(connection: CanvasConnection) {
    editCanvasGraph((item) => {
      const connections = item.connections?.filter(({ sourceId, targetId }) =>
        sourceId !== connection.sourceId || targetId !== connection.targetId)
      return connections?.length === item.connections?.length ? item : { ...item, connections }
    })
  }

  const trashButton = trashTarget?.trashed ? '彻底删除' : '移入回收站'
  const trashDescription = trashTarget?.trashed
    ? `将彻底删除「${trashTarget.name}」${trashTarget.type === 'folder' ? '及其中的所有画布' : ''}，此操作无法撤销。`
    : trashTarget?.type === 'folder' ? '文件夹及其中的项目将移入回收站。' : '可以在回收站恢复这张画布。'
  const storageMessage = !storage ? '读取本地工作区失败。当前编辑只保留在这个页面。'
    : saveFailure === 'conflict' ? '另一个标签页已保存新版工作区，这个页面的修改暂未保存。'
    : saveFailure === 'write' ? '自动保存失败，正在自动重试。请暂时不要关闭此页面。'
    : missingImages ? `部分本地图片缺失或损坏（共 ${missingImages} 张），其余画布和图片已正常恢复。` : undefined

  return <>
    <div ref={frame} className="frame">
      <Topbar activeId={activeId} openProjects={openProjects} assetsOpen={Boolean(assetTab)} assetsActive={assetsActive}
        panel={settingsOpen ? 'settings' : menu?.kind} onAssets={() => openAssets()} onCloseAssets={closeAssetsTab}
        onHome={() => showPage(null)} onCreate={createCanvas} onOpen={showPage} onClose={closeTab}
        onUtility={(kind, anchor) => {
          if (kind === 'settings') {
            setMenu(null)
            setSettingsOpen(true)
          } else toggleMenu({ kind, anchor })
        }} />
      <main>
        <Home hidden={Boolean(active) || assetsActive} collection={collection} projects={projects} folder={folder} filter={filter} views={views}
          renaming={renaming} menuProject={menu?.kind === 'card' ? menu.id : undefined}
          onFilter={(next) => { closeMenu(); setFolderId(null); setFilter(next) }} onView={setView}
          onOpenAssets={openAssets} onPreview={setAsset}
          onBack={() => setFolderId(null)} onCreate={createCanvas} onOpen={openProject} onMenu={showCardMenu}
          onMove={moveProject}
          onRename={setRenaming} onName={(id, name) => {
            setRenaming((current) => current === id ? null : current)
            if (name) updateProject(id, (item) => item.name === name ? item : { ...item, name })
          }} />
        {assetTab?.active && <AssetLibrary collection={collection} category={assetTab.category} onPreview={setAsset}
          onImportImages={(files) => uploadAssetImages(files)}
          onCreatePrompt={createLibraryPrompt}
          onUpdatePrompt={updateLibraryPrompt}
          onDeleteAsset={deleteAsset}
          onCategory={(category) => setAssetTab({ active: true, category })} />}
        {active && <Canvas key={active.id} project={active} helpOpen={menu?.kind === 'help'}
          enteringNodeIds={enteringNodeIds} onCardEntered={finishCardEntrance}
          pendingConnection={menu?.kind === 'add' && menu.connection ? { ...menu.connection.origin, point: menu.position } : undefined}
          defaultImageDraft={defaultImageDraft}
          imageAssetStatus={(node, result) => assetStatus(active.id, node, result)}
          onAddImageAsset={(node, result) => void addImageAsset(active, node, result)}
          onDuplicateResult={(node, result) => addImageBeside(active.id, node.id, result.source, result.size)?.id}
          onSaveImageEdit={(id, mode, blob, size) => addImageBeside(active.id, id, localImage(blob), size, mode)}
          onAddGridTiles={(id, source, tiles) => addGridTiles(active.id, id, source, tiles)}
          isPromptSaved={(node) => isPromptSaved(active.id, node)} onAddPromptAsset={(node) => addPromptAsset(active, node)}
          minimapOpen={minimapOpen} onMinimap={() => setMinimapOpen((open) => !open)}
          showConnections={showConnections} onToggleConnections={() => setShowConnections((visible) => !visible)}
          snapToGrid={snapToGrid} onToggleGridSnap={() => setSnapToGrid((enabled) => !enabled)}
          onHelp={(anchor) => toggleMenu({ kind: 'help', anchor })}
          onAddMenu={(anchor, point, position, connection) => toggleMenu({ kind: 'add', anchor, point, position, connection })}
          onImportImages={(position, files) => {
            closeMenu()
            void uploadCanvasImages({ projectId: active.id, position }, files)
          }}
          onViewport={onViewport} onMoveNodes={moveCanvasNodes} onUpdateNode={updateImageNode} onUpdateMediaNode={updateMediaNode}
          onImageSize={(id, result, size) => updateImageNode(id, (node) => rememberImageResultSize(node, result, size), 'metadata')}
          onConnect={connectNodes} onDismissMenu={() => closeMenu()}
          onDisconnect={disconnectNodes} onDeleteNodes={deleteCanvasNodes} onFinishMoveNodes={finishMoveCanvasNodes} onHistory={applyCanvasHistory}
          imageStatus={(id) => generationStatus[generationJobKey(active.id, id)]} onGenerate={generateImageNode} onGenerateText={generateTextNode} />}
      </main>
    </div>
    <Popover menu={menu} projects={projects} onClose={closeMenu}
      pluginPanel={<PluginPanel installed={plugins} canvasOpen={!!active && !assetsActive} onRun={runPlugin}
        onInstall={async plugin => {
          flushSync(() => setPlugins(current => current.some(item => item.id === plugin.id) ? current : [...current, plugin]))
          await waitForSave()
        }}
        onRemove={async id => {
          flushSync(() => setPlugins(current => current.filter(plugin => plugin.id !== id)))
          await waitForSave()
        }} />}
      onProjectCommand={runCommand} onMove={moveProject} onCreateFolder={openNewFolder} onAdd={addNode} onUpload={chooseCanvasImage} />
    <Settings open={settingsOpen} onClose={() => setSettingsOpen(false)} preferences={preferences}
      onPreferences={changePreferences} onImportPreferences={importPreferences} />
    {storageMessage && <p className="workspace-storage-message" role="alert">{storageMessage}</p>}
    <input ref={coverInput} id="project-cover-file" type="file" accept="image/*" hidden onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      const target = coverTarget.current
      coverTarget.current = null
      if (file && target) void changeCover(target, file)
    }} />
    <input ref={uploadInput} id="canvas-upload-file" type="file" accept="image/*" hidden
      onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        const target = uploadTarget.current
        uploadTarget.current = null
        event.currentTarget.value = ''
        if (file && target) void uploadCanvasImages(target, [file])
      }} />
    <dialog ref={trashDialog} id="project-dialog" aria-labelledby="dialog-title" aria-describedby="dialog-description" onClose={() => {
      if (trashId && !latestProjects.current.some((item) => item.id === trashId)) {
        frame.current?.querySelector<HTMLElement>('#projects .card-more, [data-filter="trash"][aria-pressed="true"]')?.focus({ preventScroll: true })
      }
      setTrashId(null)
    }}>
      <form method="dialog" id="project-form" onSubmit={(event) => {
        if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'confirm') confirmTrash()
      }}>
        <h2 id="dialog-title">{trashButton}？</h2>
        <p id="dialog-description">{trashDescription}</p>
        <div className="dialog-buttons">
          <button type="submit" value="cancel" autoFocus>取消</button>
          <button className="primary" type="submit" value="confirm">{trashButton}</button>
        </div>
      </form>
    </dialog>
    {newFolderCanvasId && <dialog ref={newFolderDialog} aria-labelledby="new-folder-title" onClose={() => setNewFolderCanvasId(null)}>
      <form onSubmit={(event) => {
        event.preventDefault()
        const name = new FormData(event.currentTarget).get('name')
        if (typeof name === 'string' && name.trim()) {
          createFolderAndMove(name.trim())
          newFolderDialog.current?.close()
        }
      }}>
        <h2 id="new-folder-title">新建文件夹</h2>
        <label className="folder-name-field">文件夹名称
          <input name="name" type="text" defaultValue="未命名文件夹" maxLength={48} required pattern={'.*\\S.*'} autoFocus />
        </label>
        <div className="dialog-buttons">
          <button type="button" onClick={() => newFolderDialog.current?.close()}>取消</button>
          <button type="submit" className="primary">创建并移动</button>
        </div>
      </form>
    </dialog>}
    <dialog ref={assetPreview} className={assetsActive && asset ? 'preview is-library-' + asset.type : 'preview'}
      id="asset-preview" aria-label="资产预览" onClose={() => setAsset(undefined)}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close()
      }}>
      {asset?.type === 'image' && <WorkspaceImage source={asset.source} alt={asset.name} referrerPolicy="no-referrer" />}
      {asset?.type === 'prompt' && <><h2>{asset.name}</h2><p>{asset.content}</p></>}
      <form method="dialog"><button>关闭</button></form>
    </dialog>
  </>
}
