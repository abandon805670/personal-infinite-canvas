import { PreviewCache, previewDimensions, previewTiers } from './canvasPreview'
import type { PreviewWork } from './canvasPreview'
import type { ImageSize } from './projects'

type Receive = (image: Blob, provisional?: boolean) => void
interface Job {
  key: string
  blob: Blob
  size: ImageSize
  edge: number
  clients: Map<Receive, number>
  running: boolean
}

const cache = new PreviewCache()
const sources = new WeakMap<Blob, number>()
const unsupported = new WeakSet<Blob>()
let nextId = 0
const jobs = new Map<string, Job>()
const idle: Worker[] = []
const concurrency = (globalThis.navigator?.hardwareConcurrency ?? 2) >= 8 ? 4 : 2
let running = 0
let large = false
let disabled = false
let scheduled = false
let cleanup: number | undefined
let compactTimer: number | undefined
let compacting = false

export function retainPreview(blob: Blob) {
  cache.retain(blob)
}

export function releasePreview(blob: Blob) {
  if (cache.release(blob)) schedule()
}

// Never delay a visible image for compression. Only one released preview
// can be compacted at a time and new display jobs can still start immediately.
function compactNext() {
  const item = cache.takeReleased()
  if (!item) return
  compacting = true
  dispatch({ blob: item.blob, compact: true }, result => {
    compacting = false
    if (result) cache.replaceIfSmaller(item.key, item.blob, result)
    schedule()
  })
}

// Batch requests from the same render before choosing visible cards over overscan.
function schedule() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    clearTimeout(cleanup)
    clearTimeout(compactTimer)
    while (running + Number(compacting) < concurrency && !large) {
      let next: Job | undefined
      let best = Infinity
      for (const job of jobs.values()) {
        if (job.running) continue
        for (const priority of job.clients.values()) {
          if (priority < best) {
            next = job
            best = priority
          }
        }
        if (best === 0) break
      }
      if (!next) break
      const heavy = next.size.width * next.size.height > 4_000_000
      if (heavy && running) break
      run(next, heavy)
    }
    if (!running && !compacting && !disabled && cache.hasReleased) {
      compactTimer = window.setTimeout(compactNext, 80)
    }
    if (!running && idle.length) cleanup = window.setTimeout(() => {
      for (const worker of idle.splice(0)) worker.terminate()
    }, 10_000)
  })
}

function run(job: Job, heavy: boolean) {
  job.running = true
  running++
  large = heavy
  const { key, blob, size, edge } = job
  dispatch({ blob, ...previewDimensions(size, edge) }, result => {
    running--
    large = false
    jobs.delete(key)
    if (result?.size) {
      cache.put(key, result, edge >= 768 && result.size >= 64 * 1024)
      // A fast pan can unmount the last card before the worker finishes.
      if (!job.clients.size) cache.release(result)
    } else unsupported.add(blob)
    for (const receive of job.clients.keys()) receive(result?.size ? result : blob)
    schedule()
  })
}

function dispatch(work: PreviewWork, done: (result: Blob | null) => void) {
  let worker: Worker | undefined
  let timer: number | undefined
  function finish(result: Blob | null, broken = false) {
    clearTimeout(timer)
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      if (broken) worker.terminate()
      else idle.push(worker)
    }
    done(result)
  }

  if (disabled) return finish(null)
  try {
    worker = idle.pop() ?? new Worker(new URL('./canvasPreview.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Blob | null>) => finish(data)
    worker.onerror = worker.onmessageerror = () => {
      if (!('compact' in work)) disabled = true
      finish(null, true)
    }
    timer = window.setTimeout(() => finish(null, true), 15_000)
    worker.postMessage(work)
  } catch {
    if (!('compact' in work)) disabled = true
    finish(null, true)
  }
}

// Identity is the Blob, not a persistent id which may be reused after recovery.
// The cache contains only resized bytes and numeric keys, never full-size sources.
export function requestPreview(blob: Blob, size: ImageSize, edge: number, priority: number, receive: Receive) {
  if (!edge || disabled || unsupported.has(blob) || typeof OffscreenCanvas === 'undefined' ||
      typeof createImageBitmap === 'undefined' || !['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) {
    receive(blob)
    return
  }
  if (!sources.has(blob)) sources.set(blob, ++nextId)
  const prefix = sources.get(blob) + ':'
  const key = prefix + edge
  const hit = cache.get(key)
  if (hit) {
    receive(hit)
    return
  }
  // A nearby tier is available immediately when coming back at another zoom.
  // Prefer an existing sharper preview within one tier to doing more work.
  const index = previewTiers.indexOf(edge)
  const sharper = index >= 0 && index + 1 < previewTiers.length && cache.get(prefix + previewTiers[index + 1])
  if (sharper) {
    receive(sharper)
    return
  }
  const smaller = index > 0 && cache.get(prefix + previewTiers[index - 1])
  if (smaller) receive(smaller, true)

  let job = jobs.get(key)
  if (!job) {
    job = { key, blob, size, edge, clients: new Map(), running: false }
    jobs.set(key, job)
  }
  job.clients.set(receive, priority)
  schedule()
  return () => {
    job.clients.delete(receive)
    if (!job.running && !job.clients.size) jobs.delete(key)
  }
}
