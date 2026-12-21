// Separate from the canvas undo history, workspace saves and configuration exports.
export interface RequestCall {
  startedAt: number
  requested?: number
  received?: number
  duration?: number
  http?: number
  remoteId?: string
  slot?: number
  remoteStatus?: 'queued' | 'submitted' | 'processing' | 'completed' | 'failed'
  progress?: string
  reconnecting?: boolean
  authFailedFingerprint?: string
  code?: string
  error?: string
}

export interface RequestEntry {
  id: string
  startedAt: number
  finishedAt?: number
  canvas: string
  channel: string
  model: string
  modelId: string
  protocol: string
  kind: '图片生成' | '图层拆分' | '文本生成'
  references: number
  prompt: string
  ratio?: string
  resolution?: string
  target?: number
  options?: Record<string, string>
  parameters?: string
  transport?: string
  status: 'running' | 'saving' | 'recovering' | 'paused' | 'completed' | 'partial' | 'failed' | 'cancelled'
  issue?: string
  calls?: RequestCall[]
  formats?: string[]
  characters?: number
}

const databaseName = 'infinite-canvas-request-logs'
const storeName = 'requests'
const limit = 500
const listeners = new Set<() => void>()
let snapshot = { entries: [] as RequestEntry[], loading: true, storageError: false }
export const getRequestLogs = () => snapshot
export function subscribeRequestLogs(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

function publish(entries: RequestEntry[], storageError = snapshot.storageError) {
  snapshot = { entries, loading: false, storageError }
  listeners.forEach(notify => notify())
}

let connection: Promise<IDBDatabase | undefined> | undefined
function openLogs() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(storeName, { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const read = db.transaction(storeName).objectStore(storeName).getAll()
      read.onerror = () => reject(read.error)
      read.onsuccess = () => {
        publish(read.result.sort((a, b) => b.startedAt - a.startedAt).slice(0, limit))
        resolve(db)
      }
    }
  }).catch(() => {
    publish(snapshot.entries, true)
    return undefined
  })
}

// Never let quota or private browsing restrictions interrupt generation.
function persist(db: IDBDatabase | undefined, write: (store: IDBObjectStore) => void) {
  if (!db) return
  const failed = () => publish(snapshot.entries, true)
  try {
    const tx = db.transaction(storeName, 'readwrite')
    tx.onabort = failed
    write(tx.objectStore(storeName))
  } catch { failed() }
}

export async function addRequest(entry: RequestEntry) {
  const db = await openLogs()
  const next = [entry, ...snapshot.entries]
  const expired = next.splice(limit)
  publish(next)
  persist(db, store => {
    store.put(entry)
    for (const old of expired) store.delete(old.id)
  })
}

export async function updateRequest(id: string, patch: Partial<RequestEntry>) {
  const db = await openLogs()
  const index = snapshot.entries.findIndex(entry => entry.id === id)
  if (index < 0) return // Already cleared or expired while the request was running.
  const next = [...snapshot.entries]
  const entry = { ...next[index], ...patch }
  next[index] = entry
  publish(next)
  persist(db, store => store.put(entry))
}

export async function clearRequestLogs() {
  const db = await openLogs()
  publish([])
  persist(db, store => store.clear())
}

export async function restoreRequestLogs(pending: Set<string>) {
  await openLogs()
  for (const entry of snapshot.entries) {
    if (['running', 'saving', 'recovering', 'paused'].includes(entry.status) && !pending.has(entry.id)) {
      void updateRequest(entry.id, { status: 'failed', issue: '页面已关闭或刷新，未能确认请求结果。' })
    }
  }
}
