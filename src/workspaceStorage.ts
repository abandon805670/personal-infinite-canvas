import type { ImageReference, ImageSource, LocalImage, Project, ProjectFilter, ViewModes } from './projects'
import { isDerivedImageConnection, mapBatchSettingsImages } from './projects'
import { identifyImageBlob } from '../scripts/image-mime.mjs'
import { isUsableTaskImage, uniqueId } from './WorkspaceImage'
import type { PreferencesState } from './settings/preferencesData'
import type { AssetLibraryTab, SavedImageAsset, SavedPromptAsset } from './assetLibraryData'
import { removeUnchangedDemoProjects } from './legacyDemoProjects'
import type { InstalledPlugin } from './plugins/canvasPlugins'

export const workspaceDatabaseName = 'personal-infinite-canvas'
export const workspaceDatabaseVersion = 1
export const workspaceStore = 'workspace'
export const workspaceImagesStore = 'images'
const workspaceKey = 'current'

export interface WorkspaceData<Source = ImageSource> {
  projects: Project<Source>[]
  activeId: string | null
  openIds: string[]
  assetTab?: AssetLibraryTab
  imageAssets?: SavedImageAsset<Source>[]
  promptAssets?: SavedPromptAsset[]
  folderId: string | null
  filter: ProjectFilter
  views: ViewModes
  minimapOpen: boolean
  showConnections?: boolean
  snapToGrid?: boolean
  preferences?: PreferencesState
  plugins?: InstalledPlugin[]
  nextId: number
}

type StoredSource = string | { imageId: string }
interface WorkspaceRecord {
  data: WorkspaceData<StoredSource>
  revision: number
  writer: string
  savedAt: number
  images: { id: string; size: number }[]
}

export interface WorkspaceStorage {
  data?: WorkspaceData
  initialMissingImages: number
  save: (data: WorkspaceData) => Promise<number>
  isStale: () => Promise<boolean>
}

export class WorkspaceConflict extends Error {}

let connection: Promise<IDBDatabase> | undefined

function openDatabase() {
  if (connection) return connection
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(workspaceDatabaseName, workspaceDatabaseVersion)
    let blocked = false
    request.onupgradeneeded = () => {
      request.result.createObjectStore(workspaceStore)
      request.result.createObjectStore(workspaceImagesStore, { keyPath: 'id' })
    }
    request.onblocked = () => {
      blocked = true
      reject(new Error('Workspace database upgrade is blocked'))
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      if (blocked) {
        database.close()
        return
      }
      database.onversionchange = () => {
        database.close()
        connection = undefined
      }
      database.onclose = () => { connection = undefined }
      resolve(database)
    }
  })
  connection = pending
  void pending.catch(() => { if (connection === pending) connection = undefined })
  return pending
}

function readResult<Value>(request: IDBRequest<Value>) {
  return new Promise<Value>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function completed(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('Workspace storage transaction was aborted'))
  })
}

function mapProjectImages<From, To>(project: Project<From>, map: (source: From) => To): Project<To> {
  const references = (items: ImageReference<From>[]) => items.map((item) => ({ ...item, source: map(item.source) }))
  if (project.type === 'folder') return project
  const uploads = new Set(project.imageNodes?.filter(({ uploadedSize }) => uploadedSize).map(({ id }) => id))
  return {
    ...project,
    connections: uploads.size ? project.connections?.filter((connection) =>
      isDerivedImageConnection(connection) || !uploads.has(connection.targetId)) : project.connections,
    cover: project.cover === undefined ? undefined : map(project.cover),
    mediaNodes: project.mediaNodes?.map((node) => ({
      ...node,
      textGeneration: node.textGeneration && {
        ...node.textGeneration,
        references: references(node.textGeneration.references),
      },
    })),
    imageNodes: project.imageNodes?.map((node) => ({
      ...node,
      results: node.results?.map(map),
      resultBatches: node.resultBatches?.map((batch) => ({ ...batch, results: batch.results.map(map),
        settings: batch.settings && mapBatchSettingsImages(batch.settings, map) })),
      pendingTask: node.pendingTask && { ...node.pendingTask, settings: mapBatchSettingsImages(node.pendingTask.settings, map) },
      batchDraft: node.batchDraft && { ...node.batchDraft, settings: mapBatchSettingsImages(node.batchDraft.settings, map) },
      generation: node.generation && {
        ...node.generation,
        references: references(node.generation.references),
      },
    })),
  }
}

function mapWorkspaceImages<From, To>(data: WorkspaceData<From>, map: (source: From) => To): WorkspaceData<To> {
  return {
    ...data,
    imageAssets: data.imageAssets?.map((asset) => ({ ...asset, source: map(asset.source) })),
    projects: data.projects.map(project => mapProjectImages(project, map)),
  }
}

export function replaceProjectMissingImages(projects: Project[], repaired: ReadonlyMap<string, LocalImage>): Project[] {
  if (!repaired.size) return projects
  // recordProjectEdits uses object identity to update canvas and parent folder timestamps.
  let next = projects
  projects.forEach((project, index) => {
    let changed = false
    const mapped = mapProjectImages(project, (source): ImageSource => {
      if (typeof source === 'string' || !isMissingImage(source)) return source
      const replacement = repaired.get(source.id)
      if (!replacement) return source
      changed = true
      return replacement
    })
    if (!changed) return
    if (next === projects) next = projects.slice()
    next[index] = mapped
  })
  return next
}

export function replaceAssetMissingImages(assets: SavedImageAsset[], repaired: ReadonlyMap<string, LocalImage>): SavedImageAsset[] {
  if (!repaired.size) return assets
  let changed = false
  const next = assets.map((asset) => {
    if (typeof asset.source === 'string' || !isMissingImage(asset.source)) return asset
    const replacement = repaired.get(asset.source.id)
    if (!replacement) return asset
    changed = true
    return { ...asset, source: replacement }
  })
  return changed ? next : assets
}

const missingImageSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#232830"/><text x="256" y="256" fill="#9aa4b2" font-family="sans-serif" font-size="24" text-anchor="middle" dominant-baseline="middle">图片文件缺失</text></svg>'
const missingImagePlaceholders = new WeakSet<LocalImage>()

export function isMissingImage(source: ImageSource | undefined): boolean {
  return Boolean(source && typeof source !== 'string' && missingImagePlaceholders.has(source))
}

function missingWorkspaceImage(id: string): LocalImage {
  const image: LocalImage = { id, blob: new Blob([missingImageSvg], { type: 'image/svg+xml' }) }
  missingImagePlaceholders.add(image)
  return image
}

export function hydrateWorkspaceData(record: { data: WorkspaceData<StoredSource> }, images: ReadonlyMap<string, LocalImage>) {
  const missingIds = new Set<string>()
  const placeholders = new Map<string, LocalImage>()
  const data = mapWorkspaceImages<StoredSource, ImageSource>(record.data, (source) => {
    if (typeof source === 'string') return source
    const image = images.get(source.imageId)
    if (image && image.blob instanceof Blob && image.blob.size > 0) return image
    missingIds.add(source.imageId)
    let placeholder = placeholders.get(source.imageId)
    if (!placeholder) {
      placeholder = missingWorkspaceImage(source.imageId)
      placeholders.set(source.imageId, placeholder)
    }
    return placeholder
  })
  return { data, missingIds }
}

async function saveWorkspace(database: IDBDatabase, data: WorkspaceData, baseRevision: number, writer: string, missingOnDiskIds: Set<string>) {
  const images = new Map<string, LocalImage>()
  const referencedIds = new Set<string>()
  const encoded = mapWorkspaceImages<ImageSource, StoredSource>(data, (source) => {
    if (typeof source === 'string') return source
    referencedIds.add(source.id)
    if (!isMissingImage(source)) images.set(source.id, source)
    return { imageId: source.id }
  })

  const transaction = database.transaction([workspaceStore, workspaceImagesStore], 'readwrite')
  const done = completed(transaction)
  const state = transaction.objectStore(workspaceStore)
  const files = transaction.objectStore(workspaceImagesStore)
  const request = state.get(workspaceKey)
  let failure: unknown
  let missingCount = 0
  request.onsuccess = () => {
    try {
      const previous = request.result as WorkspaceRecord | undefined
      if ((previous?.revision ?? 0) !== baseRevision && previous?.writer !== writer) {
        throw new WorkspaceConflict('Another page has saved a newer workspace')
      }
      const previousMeta = new Map((previous?.images ?? []).map((item) => [item.id, item]))
      for (const [id, image] of images) {
        if (!previousMeta.has(id) || missingOnDiskIds.has(id)) files.put(image)
      }
      for (const id of previousMeta.keys()) {
        // Never delete a stored image blob while any card, batch, or asset still references its ID.
        if (!referencedIds.has(id)) files.delete(id)
      }
      const keptMeta = [...images.values()].map(({ id, blob }) => ({ id, size: blob.size }))
      for (const [id, meta] of previousMeta) {
        if (!images.has(id) && referencedIds.has(id) && !missingOnDiskIds.has(id)) keptMeta.push(meta)
      }
      missingCount = referencedIds.size - keptMeta.length
      const record: WorkspaceRecord = {
        data: encoded,
        revision: (previous?.revision ?? 0) + 1,
        writer,
        savedAt: Date.now(),
        images: keptMeta,
      }
      state.put(record, workspaceKey)
      transaction.commit?.()
    } catch (error) {
      failure = error
      // The browser may already have aborted the transaction during a file write.
      try { transaction.abort() } catch { /* Preserve the original write failure. */ }
    }
  }
  await done.catch((error) => { throw failure ?? error })
  if (failure) throw failure
  for (const id of images.keys()) missingOnDiskIds.delete(id)
  return missingCount
}

async function isWorkspaceStale(database: IDBDatabase, baseRevision: number, writer: string) {
  const transaction = database.transaction(workspaceStore)
  const [record] = await Promise.all([
    readResult<WorkspaceRecord | undefined>(transaction.objectStore(workspaceStore).get(workspaceKey)),
    completed(transaction),
  ])
  return (record?.revision ?? 0) !== baseRevision && record?.writer !== writer
}

export async function openWorkspace(): Promise<WorkspaceStorage> {
  const database = await openDatabase()
  const transaction = database.transaction([workspaceStore, workspaceImagesStore])
  const [record, files] = await Promise.all([
    readResult<WorkspaceRecord | undefined>(transaction.objectStore(workspaceStore).get(workspaceKey)),
    readResult<LocalImage[]>(transaction.objectStore(workspaceImagesStore).getAll()),
    completed(transaction),
  ])
  const images = new Map(files
    .filter((image) => image && typeof image.id === 'string' && image.blob instanceof Blob && image.blob.size > 0)
    .map((image) => [image.id, image]))
  // Old uploads could contain arbitrary file types. Check document-capable
  // types before any component creates a URL. Leave rejected originals on disk.
  for (const [id, image] of images) {
    if (/^image\/(?:png|jpe?g|gif|webp|bmp|avif|tiff|heic|heif|x-icon)$/.test(image.blob.type)) continue
    const checked = await identifyImageBlob(image.blob).catch(() => undefined)
    if (checked) images.set(id, { id, blob: checked })
    else images.delete(id)
  }
  // Fully decode only files belonging to unfinished tasks, after the readonly transaction
  // closes. A damaged file must follow exactly the same repair path as an absent one.
  const pending = new Set<string>()
  for (const project of record?.data.projects ?? []) {
    if (project.type === 'folder') continue
    for (const node of project.imageNodes ?? []) if (node.pendingTask) pending.add(node.pendingTask.id)
  }
  if (pending.size) {
    for (const [id, image] of images) {
      if (pending.has(id.slice(0, id.lastIndexOf('-'))) && !await isUsableTaskImage(image.blob)) images.delete(id)
    }
  }
  const hydrated = record ? hydrateWorkspaceData(record, images) : undefined
  const missingOnDiskIds = new Set(hydrated?.missingIds)
  const writer = uniqueId()
  const baseRevision = record?.revision ?? 0
  return {
    data: hydrated && removeUnchangedDemoProjects(hydrated.data),
    initialMissingImages: missingOnDiskIds.size,
    save: (next) => saveWorkspace(database, next, baseRevision, writer, missingOnDiskIds),
    isStale: () => isWorkspaceStale(database, baseRevision, writer),
  }
}

export async function readWorkspaceStats() {
  const database = await openDatabase()
  const transaction = database.transaction(workspaceStore)
  const [record] = await Promise.all([
    readResult<WorkspaceRecord | undefined>(transaction.objectStore(workspaceStore).get(workspaceKey)),
    completed(transaction),
  ])
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined)
  return {
    savedAt: record?.savedAt,
    workspaceCount: record ? 1 : 0,
    workspaceBytes: record ? new TextEncoder().encode(JSON.stringify(record)).byteLength : 0,
    imageCount: record?.images.length ?? 0,
    imageBytes: record?.images.reduce((sum, image) => sum + image.size, 0) ?? 0,
    usage: estimate?.usage,
    quota: estimate?.quota,
  }
}
