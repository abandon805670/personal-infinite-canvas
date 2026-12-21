import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { atomicWrite, createTaskStore, retention } from './task-store.mjs'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'canvas-storage-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  return base
}

test('atomic journals stay valid under concurrent writes and leave no shared temporary file', async t => {
  const dir = await fixture(t)
  const path = join(dir, 'task.json')
  await Promise.all(Array.from({ length: 12 }, (_, revision) => atomicWrite(path, JSON.stringify({ revision, payload: 'x'.repeat(4000) }))))
  const state = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(state.payload.length, 4000)
  assert.ok(state.revision >= 0 && state.revision < 12)
  assert.deepEqual(await readdir(dir), ['task.json'])
  assert.equal((await stat(path)).mode & 0o777, 0o600)
})

test('both legacy stores migrate to the durable directory without losing images or receipts', async t => {
  const base = await fixture(t)
  const old = [join(base, 'old-async'), join(base, 'old-sync')]
  const root = join(base, 'tasks')
  const store = createTaskStore(root, old)
  const ids = []
  for (const [index, source] of old.entries()) {
    const id = crypto.randomUUID()
    ids.push(id)
    const dir = join(source, id)
    await mkdir(dir, { recursive: true })
    await atomicWrite(join(dir, '0'), 'image-' + index)
    await atomicWrite(join(dir, 'task.json'), JSON.stringify({ status: 'running', images: [{ index: 0, mime: 'image/png' }], calls: [{ remoteId: 'receipt-' + index }] }))
  }
  await store.initialize()
  await store.initialize()
  for (const [index, id] of ids.entries()) {
    assert.equal(await store.directory(id), join(root, id))
    assert.equal(await readFile(join(root, id, '0'), 'utf8'), 'image-' + index)
    assert.equal(JSON.parse(await readFile(join(root, id, 'task.json'), 'utf8')).calls[0].remoteId, 'receipt-' + index)
    await assert.rejects(stat(join(old[index], id)), { code: 'ENOENT' })
  }
})

test('cleanup expires old terminal tasks, protects pending results and counts unreadable data toward the quota', async t => {
  const base = await fixture(t)
  const store = createTaskStore(base, [])
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  async function record(status, age, images = []) {
    const id = crypto.randomUUID()
    const dir = join(base, id)
    await mkdir(dir)
    await atomicWrite(join(dir, 'task.json'), JSON.stringify({ status, images, calls: [], finishedAt: now - age }))
    return id
  }
  const expired = await record('completed', 8 * day)
  const running = await record('running', 20 * day)
  const saving = await record('saving', 20 * day, [{ index: 0, url: 'https://example.invalid/image' }])
  const paused = await record('paused', 20 * day)
  const recovering = await record('recovering', 20 * day)
  const active = await record('completed', 20 * day)
  const recent = await record('completed', 60_000)
  const receipt = await record('completed', 20 * day, [{ index: 0, url: 'https://example.invalid/legacy' }])
  const invalid = crypto.randomUUID()
  await mkdir(join(base, invalid))
  await atomicWrite(join(base, invalid, 'task.json'), 'invalid json')
  await atomicWrite(join(base, invalid, '0'), Buffer.alloc(1024))
  const result = await store.cleanup(new Set([active]), retention, now)
  assert.deepEqual(result.removed, [expired])
  for (const id of [running, saving, paused, recovering, active, recent, receipt, invalid]) await stat(join(base, id))
  assert.ok(result.bytes >= 1024)
  const older = await record('partial', 2 * day)
  const limited = await store.cleanup(new Set([active]), { ...retention, maxTasks: 1, maxBytes: 1 }, now)
  assert.deepEqual(limited.removed, [older])
  await stat(join(base, recent))
})
