import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WorkspaceConflict } from './workspaceStorage'
import type { WorkspaceData, WorkspaceStorage } from './workspaceStorage'

type Failure = 'write' | 'conflict' | undefined

// One writer per mounted workspace. A pending snapshot always supersedes older work.
export function workspaceQueue(storage: WorkspaceStorage | undefined,
  report: (failure: Failure, missing?: number) => void) {
  let pending: WorkspaceData | undefined
  let writing: Promise<boolean> | undefined
  let conflicted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let nextWrite = 0
  let retries = 0
  let detached = false
  let revision = 0
  let editing = false
  const observers = new Set<(saved: boolean) => void>()

  // Keep the task lock while an automatic retry is pending, without forcing extra writes.
  function waitForRetry(signal: AbortSignal) {
    if (!storage || detached || signal.aborted || conflicted) return Promise.resolve(false)
    if (!pending && !writing) return Promise.resolve(true)
    return new Promise<boolean>(resolve => {
      const abort = () => finish(false)
      function finish(saved: boolean) {
        observers.delete(finish)
        signal.removeEventListener('abort', abort)
        resolve(saved)
      }
      observers.add(finish)
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  function schedule() {
    if (!pending || writing || conflicted || timer || detached) return
    const delay = nextWrite - Date.now()
    if (delay > 0) timer = setTimeout(flush, delay)
    else void flush()
  }

  function flush(): Promise<boolean> | undefined {
    clearTimeout(timer)
    timer = undefined
    if (!storage || conflicted || writing || !pending) return writing
    const snapshot = pending
    pending = undefined
    nextWrite = Date.now() + 180
    writing = storage.save(snapshot).then(
      missing => {
        retries = 0
        report(undefined, missing)
        return true
      },
      (error: unknown) => {
        pending ??= snapshot
        conflicted = error instanceof WorkspaceConflict
        nextWrite = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(retries++, 5))
        report(conflicted ? 'conflict' : 'write')
        return false
      },
    ).finally(() => {
      writing = undefined
      if (conflicted || !pending) observers.forEach(finish => finish(!conflicted))
      schedule()
    })
    return writing
  }

  async function waitForSave() {
    if (!storage) throw new Error('当前工作区无法保存，请检查浏览器存储。')
    while (!conflicted) {
      const write = flush()
      if (!write) return
      if (!await write && !conflicted) throw new Error('本次修改未保存，请检查工作区存储提示。')
    }
    throw new Error('另一页面已保存此工作区，请刷新后重试。')
  }

  return {
    enqueue(data: WorkspaceData) {
      revision++
      editing = false
      if (conflicted) return
      pending = data
      schedule()
    },
    // Protect the interval between a user event and the React layout effect.
    markEdited() { editing = true },
    dirty: () => editing || !!pending || !!writing || conflicted,
    revision: () => revision,
    isConflicted: () => conflicted,
    waitForSave, waitForRetry,
    attach() { detached = false; schedule() },
    detach() {
      detached = true
      clearTimeout(timer)
      timer = undefined
      observers.forEach(finish => finish(false))
    },
  }
}

export function useWorkspaceAutosave(storage: WorkspaceStorage | undefined, data: WorkspaceData) {
  const lastSeen = useRef(!storage || storage.data ? data : undefined)
  const [failure, setFailure] = useState<Failure>()
  const [missingImages, setMissingImages] = useState(storage?.initialMissingImages ?? 0)
  // App remounts the workspace with a new key whenever the backing store changes.
  const [queue] = useState(() => workspaceQueue(storage, (error, missing) => {
    setFailure(error)
    if (missing !== undefined) setMissingImages(missing)
  }))

  useLayoutEffect(() => {
    if (lastSeen.current === data) return
    lastSeen.current = data
    queue.enqueue(data)
  }, [data, queue])

  useEffect(() => {
    queue.attach()
    const pageHide = () => { if (storage) void queue.waitForSave().catch(() => {}) }
    const visibilityChanged = () => { if (document.visibilityState === 'hidden') pageHide() }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!queue.dirty()) return
      pageHide()
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', beforeUnload)
    window.addEventListener('pagehide', pageHide)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.removeEventListener('pagehide', pageHide)
      document.removeEventListener('visibilitychange', visibilityChanged)
      queue.detach()
      pageHide()
    }
  }, [queue, storage])

  return { failure, missingImages, queue, waitForSave: queue.waitForSave, isConflicted: queue.isConflicted }
}
