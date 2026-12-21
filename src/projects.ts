import type { ImageCardTagColor } from './imageCardTags'
import type { Capability } from './settings/channelData'

export interface CanvasPoint {
  x: number
  y: number
}

export interface ImageSize {
  width: number
  height: number
}

export interface LocalImage {
  id: string
  blob: Blob
}

export type ImageSource = string | LocalImage

export interface ImageResultBatch<Source = ImageSource> {
  order: number
  results: Source[]
  settings?: ImageBatchSettings<Source>
  taskId?: string
  mainIndex?: number
  ratio?: string
  sizes?: Partial<Record<number, ImageSize>>
}

export interface ImageResult {
  source: ImageSource
  order: number
  index: number
  size?: ImageSize
}

export interface ImageNode<Source = ImageSource> extends CanvasPoint {
  id: string
  name?: string
  pendingTask?: { id: string; endpoint: string; settings: ImageBatchSettings<Source>; startingBatch?: number; asyncModel?: string }
  generationNotice?: string
  generation?: ImageGenerationDraft<Source>
  // Editable copy of recalled settings. Connections made after recall remain live.
  batchDraft?: { settings: ImageBatchSettings<Source>; connectionsAtRecall: CanvasConnection[] }
  resultBatches?: ImageResultBatch<Source>[]
  activeResultBatch?: number
  // Uploaded images and older generated nodes use the flat result list.
  results?: Source[]
  resultIndex?: number
  generationOrder?: number
  uploadedSize?: ImageSize
  tag?: string
  tagColor?: ImageCardTagColor
  folder?: string
}

export function imageResultBatches(node: ImageNode): readonly ImageResultBatch[] {
  if (node.resultBatches) return node.resultBatches
  if (!node.uploadedSize && node.results?.length) {
    return [{ order: node.generationOrder ?? 0, results: node.results, mainIndex: node.resultIndex,
      ratio: node.generation?.ratio }]
  }
  return []
}

export function activeImageBatch(node: ImageNode, batches = imageResultBatches(node)) {
  return batches.find(({ order }) => order === node.activeResultBatch) ?? batches[0]
}

export function imageBatchMainIndex(batch: ImageResultBatch) {
  const index = batch.mainIndex ?? 0
  return batch.results[index] === undefined ? 0 : index
}

export function displayedImageResult(node: ImageNode): ImageResult | undefined {
  const batch = activeImageBatch(node)
  const index = batch ? imageBatchMainIndex(batch) : node.resultIndex ?? 0
  const source = (batch?.results ?? node.results)?.[index]
  if (source !== undefined) return {
    source, order: batch?.order ?? node.generationOrder ?? 0, index, size: batch?.sizes?.[index] ?? node.uploadedSize,
  }
}

export function displayedImage(node: ImageNode) {
  return displayedImageResult(node)?.source
}

export function rememberImageResultSize(node: ImageNode, { source, order, index }: ImageResult, size: ImageSize): ImageNode {
  if (node.uploadedSize || !size.width || !size.height) return node
  const batches = imageResultBatches(node)
  const batch = batches.find((item) => item.order === order)
  if (!batch || batch.results[index] !== source) return node
  const previous = batch.sizes?.[index]
  if (previous?.width === size.width && previous.height === size.height) return node
  return {
    ...node, results: undefined, resultIndex: undefined,
    resultBatches: batches.map((item) => item === batch
      ? { ...item, sizes: { ...item.sizes, [index]: size } } : item),
  }
}

export interface MediaNode<Source = ImageSource> extends CanvasPoint {
  id: string
  capability: Exclude<Capability, '生图'>
  name?: string
  prompt: string
  modelKey: string
  textGeneration?: TextGenerationDraft<Source>
  resolution?: string
  size?: ImageSize
}

export interface ImageReference<Source = ImageSource> {
  id: string
  source: Source
  name: string
}

export interface TextGenerationDraft<Source = ImageSource> {
  prompt: string
  references: ImageReference<Source>[]
  referenceOrder?: string[]
}

export interface ImageGenerationSettings {
  model: string
  modelChannelId?: string
  modelName?: string
  ratio: string
  resolution: string
  detail: string
  complexity?: '低' | '中' | '高'
  thinkingLevel?: string
  outputFormat?: '自动' | 'PNG' | 'JPEG'
  count: string
}

export type ImageGenerationDraft<Source = ImageSource> = TextGenerationDraft<Source> & ImageGenerationSettings

export function imageGenerationSettings(draft: ImageGenerationSettings): ImageGenerationSettings {
  const { model, modelChannelId, modelName, ratio, resolution, detail, complexity, thinkingLevel, outputFormat, count } = draft
  return { model, modelChannelId, modelName, ratio, resolution, detail, complexity, thinkingLevel, outputFormat, count }
}

export type CanvasReference<Source = ImageSource> =
  | (ImageReference<Source | undefined> & { text?: never })
  | { id: string; name: string; text: string; source?: never }

export interface ImageBatchSettings<Source = ImageSource> extends ImageGenerationDraft<Source> {
  upstreamReferences: CanvasReference<Source>[]
}

export function mapBatchSettingsImages<From, To>(settings: ImageBatchSettings<From>, map: (source: From) => To): ImageBatchSettings<To> {
  return {
    ...settings, references: settings.references.map((ref) => ({ ...ref, source: map(ref.source) })),
    upstreamReferences: settings.upstreamReferences.map((ref) => ref.text !== undefined
      ? { id: ref.id, name: ref.name, text: ref.text }
      : { id: ref.id, name: ref.name, source: ref.source === undefined ? undefined : map(ref.source) }),
  }
}

export function currentImageDraft(node: ImageNode) {
  return node.batchDraft?.settings ?? node.generation
}

export function batchUpstreamReferences(draft: ImageNode['batchDraft'], live: CanvasReference[], connections: CanvasConnection[]) {
  if (!draft) return live
  // Legacy edges have no ID. The source ID identifies them within this target card.
  const atRecall = new Map(draft.connectionsAtRecall.map((edge) => [edge.sourceId, edge.id ?? edge.sourceId]))
  const current = new Map(connections.map((edge) => [edge.sourceId, edge.id ?? edge.sourceId]))
  const unchanged = (ref: CanvasReference) => atRecall.get(ref.id) === current.get(ref.id)
  return [
    ...draft.settings.upstreamReferences.filter(unchanged),
    ...live.filter((ref) => !unchanged(ref)),
  ]
}

export type ImageEditMode = 'annotation' | 'blur'

export interface CanvasConnection {
  id?: string
  sourceId: string
  targetId: string
  kind?: 'grid-split' | ImageEditMode
}

export function isDerivedImageConnection({ kind }: CanvasConnection) {
  return kind === 'grid-split' || kind === 'annotation' || kind === 'blur'
}

export interface CanvasViewport {
  x: number
  y: number
  zoom: number
}

interface ProjectDetails {
  id: string
  name: string
  createdAt?: number
  updatedAt?: number
  time?: string // Fixed caption in legacy workspaces, with no corresponding timestamp.
  trashed?: boolean
}

export interface FolderProject extends ProjectDetails {
  type: 'folder'
}

export interface CanvasProject<Source = ImageSource> extends ProjectDetails {
  type: 'canvas'
  folder?: string
  cover?: Source
  coverGenerationOrder?: number
  lastImageGeneration?: number
  lastImageSettings?: ImageGenerationSettings
  // Legacy workspaces tracked the most recently created card by ID.
  lastImageCard?: { id: string; settings: ImageGenerationSettings }
  viewport?: CanvasViewport
  imageNodes?: ImageNode<Source>[]
  mediaNodes?: MediaNode<Source>[]
  connections?: CanvasConnection[]
}

export function migrateImageSettings(project: Project): Project {
  if (project.type !== 'canvas' || project.lastImageSettings) return project
  const { lastImageCard: saved, ...canvas } = project
  const node = saved ? canvas.imageNodes?.find(node => node.id === saved.id)
    : canvas.imageNodes?.findLast(node => !node.uploadedSize)
  const draft = node && currentImageDraft(node)
  const settings = draft ?? saved?.settings
  return settings ? { ...canvas, lastImageSettings: imageGenerationSettings(settings) } : project
}

export function updateCanvasImageNode(project: CanvasProject, id: string, update: (node: ImageNode) => ImageNode,
  change?: 'settings' | 'metadata'): CanvasProject {
  const nodes = project.imageNodes ?? []
  const index = nodes.findIndex(node => node.id === id)
  if (index < 0) return project
  const next = update(nodes[index])
  if (next === nodes[index]) return project
  // Only explicit model and parameter changes affect future cards, never a batch recall or prompt edit.
  const draft = change === 'settings' && currentImageDraft(next)
  return {
    ...project,
    imageNodes: nodes.toSpliced(index, 1, next),
    lastImageSettings: draft ? imageGenerationSettings(draft) : project.lastImageSettings,
  }
}

export type Project<Source = ImageSource> = CanvasProject<Source> | FolderProject
export type ProjectFilter = 'recent' | 'folders' | 'canvases' | 'trash'
export type ViewGroup = 'assets' | 'projects'
export type ViewMode = 'grid' | 'list'
export type ViewModes = Record<ViewGroup, ViewMode>
export type ProjectCommand = 'open' | 'rename' | 'change-cover' | 'duplicate' | 'trash-item' | 'restore' | 'permanent-delete'

function visibleParent(project?: Project) {
  return project?.type === 'canvas' && !project.trashed ? project.folder : undefined
}

export function recordProjectEdits(previous: Project[], next: Project[], now: number): Project[] {
  const remaining = new Map(previous.map((project) => [project.id, project]))
  const created = new Set<string>()
  const edited = new Set<string>()
  for (const project of next) {
    const original = remaining.get(project.id)
    remaining.delete(project.id)
    if (project === original) continue
    if (original) edited.add(project.id)
    else created.add(project.id)
    const from = visibleParent(original)
    const to = visibleParent(project)
    if (from && from !== to) edited.add(from)
    if (to) edited.add(to)
  }
  for (const removed of remaining.values()) {
    const parent = visibleParent(removed)
    if (parent) edited.add(parent)
  }
  return next.map((project) => {
    if (created.has(project.id)) return { ...project, createdAt: now, updatedAt: undefined, time: undefined }
    if (edited.has(project.id)) return { ...project, updatedAt: now, time: undefined }
    return project
  })
}

const projectDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' })

export function projectTimeLabel(project: Project, now: number) {
  const timestamp = project.updatedAt ?? project.createdAt
  if (timestamp === undefined) return '时间未记录'
  const action = project.updatedAt === undefined ? '创建' : '编辑'
  const minutes = Math.floor((now - timestamp) / 60_000)
  if (minutes < 1) return '刚刚' + action
  if (minutes < 60) return action + '于' + minutes + '分钟前'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return action + '于' + hours + '小时前'
  const days = Math.floor(hours / 24)
  if (days < 7) return action + '于' + days + '天前'
  return action + '于' + projectDate.format(timestamp)
}

export function folderChildren(projects: Project[], folderId: string) {
  return projects.filter((item): item is CanvasProject => item.type === 'canvas' && item.folder === folderId && !item.trashed)
}

export function canvasCover(project: CanvasProject) {
  let latest: { source: ImageSource; order: number } | undefined
  for (const node of project.imageNodes ?? []) {
    const batch = imageResultBatches(node)[0]
    if (!batch?.results[0]) continue
    // Older saves lack generation order and fall back to their saved card order.
    if (!latest || batch.order >= latest.order) latest = { source: batch.results[0], order: batch.order }
  }
  if (!latest) return project.cover
  return project.cover && (project.coverGenerationOrder ?? -1) >= latest.order ? project.cover : latest.source
}

export function isInTrash(projects: Project[], project: Project) {
  return Boolean(project.trashed || (
    project.type === 'canvas' && projects.some((item) => item.id === project.folder && item.trashed)
  ))
}
