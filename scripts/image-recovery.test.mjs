import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, cp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import timers, { setTimeout as wait } from 'node:timers/promises'
import { promptHubsEndpoint } from './prompt-hubs-models.mjs'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const key = 'mock-private-key'
const model = 'gpt-image-2.6-flare'
const receipt = id => Response.json({ task_id: id, status: 'queued' }, { status: 202 })
const result = () => Response.json({ status: 'completed', data: [{ b64_json: png }] })
const spec = (target = 1) => ({
  id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'test-private-prompt' },
  promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
  mode: 'fixed', maxBatch: 1, target,
})

async function service(t, handler) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-recovery-'))
  const localFetch = globalThis.fetch
  let version = 0
  async function load() {
    process.env.CANVAS_TASK_DIR = join(dir, String(++version))
    return (await import('./image-tasks.mjs?run=' + crypto.randomUUID())).imageTasks
  }
  let middleware = await load()
  const server = createServer((req, res) => middleware(req, res, () => res.writeHead(404).end()))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/image-tasks'
  t.after(async () => {
    server.close()
    delete process.env.CANVAS_TASK_DIR
    await rm(dir, { recursive: true, force: true })
  })
  const calls = []
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', (url, options) => {
    calls.push({ url, ...options })
    return handler(url, options, version)
  })
  const send = (path, body, method = body ? 'POST' : 'GET') => localFetch(endpoint + path, {
    method, headers: { 'X-Canvas-Task': '1' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(2000),
  })
  const state = async id => (await send('/' + id)).json()
  async function until(id, ready) {
    for (let i = 0; i < 200; i++) {
      await wait(10)
      const value = await state(id)
      if (ready(value)) return value
    }
    assert.fail('task did not reach the expected state')
  }
  const file = id => join(dir, String(version), id, 'task.json')
  async function restart(id) {
    // Simulate a fresh process seeing only the files committed before the crash.
    const base = join(dir, String(version))
    const next = join(dir, String(version + 1), id)
    await mkdir(next, { recursive: true })
    for (const name of await readdir(join(base, id))) {
      if (name === 'task.json' || /^\d+$/.test(name)) await cp(join(base, id, name), join(next, name))
    }
    await send('/' + id, undefined, 'DELETE')
    middleware = await load()
    return state(id)
  }
  return { send, until, file, restart, calls }
}

test('restart recovers slots 3 and 4 by GET, slots 5 and 6 require a separate confirmation', async t => {
  const job = spec(6)
  const posts = []
  const recovered = []
  const api = await service(t, async (url, options, version) => {
    if (options.method === 'POST') {
      const id = options.headers['idempotency-key']
      posts.push(id)
      const persisted = JSON.parse(await readFile(api.file(job.id)))
      assert.ok(persisted.calls.some(call => call.idempotencyKey === id))
      return receipt('task_' + id.split('-').at(-1))
    }
    const id = url.split('/').at(-1)
    if (version === 1 && ['task_3', 'task_4'].includes(id)) {
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
    }
    if (version === 2) recovered.push(id)
    return result()
  })
  assert.equal((await api.send('', job)).status, 202)
  await api.until(job.id, state => state.images.length === 2 && state.calls.filter(c => c.remoteId).length === 4)
  await wait(30)
  const disk = await readFile(api.file(job.id), 'utf8')
  assert.doesNotMatch(disk, /mock-private|test-private|Bearer|base64/)
  const orphan = await api.restart(job.id)
  assert.equal(orphan.status, 'recovering')
  assert.deepEqual(orphan.images.map(i => i.index), [0, 1])
  const path = '/' + job.id
  assert.equal((await api.send(path + '/recover', { model: 'nano-banana-3', key })).status, 409)
  assert.equal((await api.send(path + '/recover', { model, key })).status, 202)
  const paused = await api.until(job.id, s => s.status === 'paused')
  assert.deepEqual(recovered.sort(), ['task_3', 'task_4'])
  assert.equal(posts.length, 4)
  assert.equal(paused.remaining, 2)
  assert.deepEqual(paused.images.map(i => i.index), [0, 1, 2, 3])
  assert.equal((await api.send(path + '/0')).status, 200)
  await wait(20)
  assert.equal((await api.restart(job.id)).status, 'paused')
  assert.equal((await api.send(path + '/recover', { model, key })).status, 409)
  const resume = { ...job, confirmRemaining: 2 }
  assert.equal((await api.send(path + '/continue', { ...resume, body: { ...job.body, prompt: 'changed' } })).status, 409)
  assert.equal((await api.send(path + '/continue', { ...resume, confirmRemaining: 4 })).status, 409)
  assert.equal(posts.length, 4)
  assert.equal((await api.send(path + '/continue', resume)).status, 202)
  const done = await api.until(job.id, s => s.status === 'completed')
  assert.deepEqual(done.images.map(i => i.index), [0, 1, 2, 3, 4, 5])
  assert.equal(posts.length, 6)
  assert.equal(new Set(posts).size, 6)
  assert.equal((await api.send('', job)).status, 200)
  assert.equal(posts.length, 6)
})

test('long outage or local poll timeout preserves the ID, definitive channel failures end the task', async t => {
  let online = false
  let failed = false
  const api = await service(t, (url, init) => {
    if (init.method === 'POST') return receipt('task_offline')
    assert.equal(url, 'https://newapi.prompt-hubs.com/v1/tasks/task_offline')
    if (!online) throw new TypeError('fetch failed')
    if (failed) return Response.json({ status: 'failed', error_message: '具体原因' })
    return result()
  })
  for (const terminal of [false, true]) {
    const job = spec()
    online = false
    failed = terminal
    await api.send('', job)
    const orphan = await api.until(job.id, s => s.status === 'recovering')
    assert.equal(orphan.calls[0].remoteId, 'task_offline')
    online = true
    const count = api.calls.length
    await api.send('/' + job.id + '/recover', { model, key })
    const done = await api.until(job.id, s => s.status === (failed ? 'failed' : 'completed'))
    if (failed) assert.match(done.issue, /具体原因/)
    assert.deepEqual(api.calls.slice(count).map(c => c.method), ['GET'])
  }
})

test('a restarted Nano Banana 3 layer task retrieves every layer from one original task', async t => {
  const job = spec()
  job.mode = 'layers'
  job.body = { ...job.body, model: 'nano-banana-3', layer: true }
  const api = await service(t, (url, init, version) => {
    if (init.method === 'POST') return receipt('task_layers')
    assert.equal(url, 'https://newapi.prompt-hubs.com/v1/tasks/task_layers')
    if (version === 1) throw new TypeError('fetch failed')
    return Response.json({ status: 'completed', data: Array.from({ length: 3 }, () => ({ b64_json: png })) })
  })
  await api.send('', job)
  await api.until(job.id, state => state.status === 'recovering')
  await wait(20)
  assert.equal((await api.restart(job.id)).status, 'recovering')
  assert.equal((await api.send('/' + job.id + '/recover', { model: job.body.model, key })).status, 202)
  const done = await api.until(job.id, state => state.status === 'completed')
  assert.deepEqual(done.images.map(image => image.index), [0, 1, 2])
  assert.equal(api.calls.filter(call => call.method === 'POST').length, 1)
})

test('no receipt after a crash pauses safely, and a cancelled job cannot be revived', async t => {
  const job = spec(4)
  const api = await service(t, () => result())
  await api.send('', job)
  await api.until(job.id, s => s.status === 'completed')
  await wait(20)
  const saved = JSON.parse(await readFile(api.file(job.id)))
  await writeFile(api.file(job.id), JSON.stringify({ ...saved, status: 'running', images: [], calls: [{ slot: 0, requested: 1 }] }))
  const orphan = await api.restart(job.id)
  assert.equal(orphan.status, 'paused')
  assert.equal(orphan.remaining, undefined)
  assert.match(orphan.issue, /无法确认/)
  const path = '/' + job.id
  assert.equal((await api.send(path + '/recover', { model, key })).status, 409)
  assert.equal((await api.send(path + '/continue', { ...job, confirmRemaining: 3 })).status, 409)
  await api.send(path, undefined, 'DELETE')
  assert.equal((await api.send(path + '/recover', { model, key })).status, 404)
  assert.equal(api.calls.length, 4)
})
