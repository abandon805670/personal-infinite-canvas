import { cp, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const taskIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const taskRoot = () => resolve(process.env.CANVAS_TASK_DIR || join(homedir(), '.infinite-canvas', 'tasks'))
export const legacyTaskRoots = () => process.env.CANVAS_TASK_DIR ? [] : [
  join(homedir(), '.infinite-canvas', 'image-tasks'), join(tmpdir(), 'personal-infinite-canvas-tasks'),
]
const day = 24 * 60 * 60 * 1000
export const retention = { ttl: 7 * day, grace: day, maxTasks: 500, maxBytes: 2 * 1024 ** 3 }

async function syncDirectory(dir) {
  // Directory fsync commits the rename as well as the file contents on local filesystems.
  let handle
  try { handle = await open(dir, 'r'); await handle.sync() }
  catch (error) { if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error.code)) throw error }
  finally { await handle?.close() }
}

export async function atomicWrite(path, bytes) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, bytes, { mode: 0o600, flag: 'wx', flush: true })
    await rename(temp, path)
    await syncDirectory(dirname(path))
  } finally { await rm(temp, { force: true }).catch(() => {}) }
}

export async function storageIdentity(root = taskRoot()) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  return createHash('sha256').update(await realpath(root)).digest('hex')
}

export function createTaskStore(root = taskRoot(), legacyRoots = legacyTaskRoots()) {
  const migrations = new Map()
  async function directory(id) {
    const dir = join(root, id)
    try { await stat(dir); return dir } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (migrations.has(id)) return migrations.get(id)
    const migration = (async () => {
      for (const legacy of legacyRoots) {
        const source = join(legacy, id)
        try {
          // Check the journal before moving anything. Never discard an unreadable record.
          const state = JSON.parse(await readFile(join(source, 'task.json'), 'utf8'))
          if (!Array.isArray(state.images) || !Array.isArray(state.calls)) continue
          await mkdir(root, { recursive: true, mode: 0o700 })
          try { await rename(source, dir) }
          catch (error) {
            if (error.code !== 'EXDEV') throw error
            const staging = join(root, '.import-' + randomUUID())
            try {
              await cp(source, staging, { recursive: true })
              for (const file of await readdir(staging)) {
                const handle = await open(join(staging, file), 'r')
                try { await handle.sync() } finally { await handle.close() }
              }
              await rename(staging, dir)
              await syncDirectory(root)
              await rm(source, { recursive: true })
            } finally { await rm(staging, { recursive: true, force: true }) }
          }
          await syncDirectory(root)
          return dir
        } catch (error) { if (error.code !== 'ENOENT') throw error }
      }
      return dir
    })()
    migrations.set(id, migration)
    try { return await migration } finally { migrations.delete(id) }
  }
  async function initialize() {
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const legacy of legacyRoots) {
      const entries = await readdir(legacy, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const entry of entries) if (entry.isDirectory() && taskIdPattern.test(entry.name)) {
        try { await directory(entry.name) }
        catch { console.error('旧任务记录无法迁移，已保留原文件：' + entry.name) }
      }
    }
  }
  async function entries() {
    const names = await readdir(root, { withFileTypes: true })
    const tasks = []
    for (const entry of names) {
      if (!entry.isDirectory() || !taskIdPattern.test(entry.name)) continue
      const dir = join(root, entry.name)
      try {
        let bytes = 0
        for (const name of await readdir(dir)) bytes += (await stat(join(dir, name))).size
        const state = await readFile(join(dir, 'task.json'), 'utf8').then(JSON.parse).catch(() => undefined)
        const info = await stat(dir)
        if (!Array.isArray(state?.images) || !Array.isArray(state?.calls)) {
          tasks.push({ id: entry.name, dir, state: { status: 'unreadable', images: [], calls: [] }, bytes, time: info.mtimeMs })
          continue
        }
        tasks.push({ id: entry.name, dir, state, bytes, time: state.finishedAt || state.updatedAt || info.mtimeMs })
      } catch { /* A concurrently removed task no longer counts toward the quota. */ }
    }
    return tasks
  }
  async function cleanup(active = new Set(), policy = retention, now = Date.now(), exclusive = (_, action) => action()) {
    const tasks = await entries()
    let bytes = tasks.reduce((sum, task) => sum + task.bytes, 0)
    let count = tasks.length
    const removed = []
    for (const task of tasks.sort((a, b) => a.time - b.time)) {
      await exclusive(task.id, async () => {
        if (active.has(task.id)) return
        const state = await readFile(join(task.dir, 'task.json'), 'utf8').then(JSON.parse).catch(() => undefined)
        if (!state || !['completed', 'partial', 'failed'].includes(state.status) ||
            state.images.some(image => image.url && !image.mime)) return
        const time = state.finishedAt || state.updatedAt || task.time
        if (now - time < policy.grace) return
        if (now - time < policy.ttl && count <= policy.maxTasks && bytes <= policy.maxBytes) return
        await rm(task.dir, { recursive: true, force: true })
        bytes -= task.bytes
        count--
        removed.push(task.id)
      })
    }
    return { bytes, count, removed }
  }
  return { root, directory, initialize, entries, cleanup }
}
