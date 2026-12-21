import { imageTransport } from './image-download.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import timers, { setTimeout as wait } from 'node:timers/promises'
import { createServer as createVite } from 'vite'
import { maxPollTimeouts, maxRecoveryAttempts, maxRecoveryWindow, promptHubsImages, recoverablePoll } from './prompt-hubs.mjs'
import { promptHubsEndpoint } from './prompt-hubs-models.mjs'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const key = 'mock-private-key'
const model = 'gpt-image-2.6-flare'
const realFetch = globalThis.fetch

async function harness(t, handler) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-reliability-'))
  let version = 0
  async function load() {
    process.env.CANVAS_TASK_DIR = join(dir, String(++version))
    return (await import('./image-tasks.mjs?rel=' + crypto.randomUUID())).imageTasks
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
  t.mock.method(imageTransport, 'get', (url, signal) => fetch(url.href, { signal }))
  const send = (path, body, method = body ? 'POST' : 'GET') => realFetch(endpoint + path, {
    method, headers: { 'X-Canvas-Task': '1' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(3000),
  })
  const state = async id => (await send('/' + id)).json()
  async function until(id, ready) {
    for (let i = 0; i < 200; i++) {
      await wait(10)
      const value = await state(id)
      if (ready(value)) return value
    }
    assert.fail('task did not reach expected state')
  }
  const file = id => join(dir, String(version), id, 'task.json')
  async function restart(id) {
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
  return { send, state, until, file, restart, calls }
}

test('continuing a paused task whose remaining calls all fail stays partial rather than failed', async t => {
  let postCount = 0
  const api = await harness(t, (url, options, version) => {
    if (options.method === 'POST') {
      postCount++
      if (version === 2) return Response.json({ error: { message: '内容审核拦截' } }, { status: 400 })
      return Response.json({ task_id: 'task_' + postCount, status: 'queued' }, { status: 202 })
    }
    const id = url.split('/').at(-1)
    // Block BOTH concurrent workers deterministically so slot 4 cannot be submitted before restart.
    if (version === 1 && ['task_2', 'task_3'].includes(id)) {
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
    }
    return Response.json({ status: 'completed', data: [{ b64_json: png }] })
  })
  const job = {
    id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'continue failure test' },
    promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
    mode: 'fixed', maxBatch: 1, target: 4,
  }
  assert.equal((await api.send('', job)).status, 202)
  await api.until(job.id, s => s.images.length === 1 && s.calls.filter(c => c.remoteId).length === 3)
  await wait(20)
  assert.equal((await api.restart(job.id)).status, 'recovering')
  assert.equal((await api.send('/' + job.id + '/recover', { model, key })).status, 202)
  const paused = await api.until(job.id, s => s.status === 'paused')
  assert.equal(paused.images.length, 3)
  assert.equal(paused.remaining, 1)
  assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 1 })).status, 202)
  const final = await api.until(job.id, s => s.status !== 'running')
  assert.equal(final.status, 'partial')
  assert.equal(final.images.length, 3)
  assert.match(final.issue, /400/)
})

test('2-hour total recovery window and caps reject before issuing any upstream request', async t => {
  const now = Date.now()
  const base = { remoteId: 'task_1', startedAt: now - 1000, reconnecting: true }
  const timeout = Object.assign(new Error('timeout'), { name: 'TimeoutError' })
  assert.equal(recoverablePoll(base, timeout, now), true)
  assert.equal(recoverablePoll({ ...base, recoveries: maxRecoveryAttempts }, timeout, now), false)
  assert.equal(recoverablePoll({ ...base, timeouts: maxPollTimeouts }, timeout, now), false)
  assert.equal(recoverablePoll({ ...base, startedAt: now - maxRecoveryWindow }, timeout, now), false)

  // Direct promptHubsImages call on an already-expired call must not invoke fetch.
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    assert.fail('must not send upstream fetch after 2-hour window expired')
  })
  await assert.rejects(
    promptHubsImages({ key, body: {} }, 'k1', { remoteId: 'task_old', startedAt: now - maxRecoveryWindow - 1000 }, new AbortController().signal, async () => {}),
    { name: 'TimeoutError' },
  )
  assert.equal(fetchMock.mock.callCount(), 0)
})

test('expired recovering task transitions to terminal on GET and POST /recover without upstream fetch', async t => {
  const api = await harness(t, (url, options) => {
    if (options.method === 'POST') return Response.json({ task_id: 'task_stale', status: 'queued' }, { status: 202 })
    throw new TypeError('fetch failed')
  })
  const job = {
    id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'stale window test' },
    promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
    mode: 'fixed', maxBatch: 1, target: 1,
  }
  assert.equal((await api.send('', job)).status, 202)
  await api.until(job.id, s => s.status === 'recovering')
  const saved = JSON.parse(await readFile(api.file(job.id), 'utf8'))
  saved.calls[0].startedAt = Date.now() - maxRecoveryWindow - 60_000
  await writeFile(api.file(job.id), JSON.stringify(saved))
  const beforeCalls = api.calls.length
  const recoverReply = await api.send('/' + job.id + '/recover', { model, key })
  assert.equal(recoverReply.status, 409)
  const expired = await api.state(job.id)
  assert.equal(expired.status, 'failed')
  assert.match(expired.issue, /超时/)
  assert.equal(api.calls.length, beforeCalls, 'no upstream GET should be sent after expiry')
})

test('401/403 stores a salted key fingerprint so a new key recovers even after refresh', async t => {
  const api = await harness(t, (url, options) => {
    if (options.method === 'POST') return Response.json({ task_id: 'task_auth', status: 'queued' }, { status: 202 })
    return Response.json({ error: { message: 'invalid api key' } }, { status: 401 })
  })
  const job = {
    id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'auth fingerprint test' },
    promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
    mode: 'fixed', maxBatch: 1, target: 1,
  }
  assert.equal((await api.send('', job)).status, 202)
  const state = await api.until(job.id, s => s.status === 'recovering')
  const disk = await readFile(api.file(job.id), 'utf8')
  assert.doesNotMatch(disk, /mock-private-key/)
  assert.match(state.calls[0].authFailedFingerprint, /^[a-f0-9]{16}$/)

  const dir = await mkdtemp(join(tmpdir(), 'canvas-vite-auth-'))
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  t.after(async () => {
    await vite.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { shouldAutoRecoverCredentials } = await vite.ssrLoadModule('/src/imageRecovery.ts')
  assert.equal(await shouldAutoRecoverCredentials(job.id, state.calls, key), false)
  assert.equal(await shouldAutoRecoverCredentials(job.id, state.calls, 'brand-new-api-key'), true)
  assert.equal(await shouldAutoRecoverCredentials(job.id, state.calls, ''), false)
})

test('permanent invalid JSON during polling terminates instead of looping in recovering', async t => {
  const api = await harness(t, (url, options) => {
    if (options.method === 'POST') return Response.json({ task_id: 'task_html', status: 'queued' }, { status: 202 })
    return new Response('<html>bad gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  })
  const job = {
    id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'html reply test' },
    promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
    mode: 'fixed', maxBatch: 1, target: 1,
  }
  assert.equal((await api.send('', job)).status, 202)
  const done = await api.until(job.id, s => s.status !== 'running')
  assert.equal(done.status, 'failed')
  assert.match(done.issue, /有效/)
})

test('permanent URL download failures exit saving into partial or failed instead of hanging', async t => {
  const api = await harness(t, (url, options) => {
    if (options.method === 'POST') {
      return Response.json({ data: [{ b64_json: png }, { url: 'https://example.test/gone.png' }] })
    }
    return new Response('gone', { status: 410 })
  })
  const job = {
    id: crypto.randomUUID(), url: 'https://example.test/v1/images/generations', key,
    body: { model: 'mock', prompt: 'download failure test' },
    promptHubsAsync: false, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
    mode: 'fixed', maxBatch: 2, target: 2,
  }
  assert.equal((await api.send('', job)).status, 202)
  const done = await api.until(job.id, s => s.status !== 'running')
  assert.equal(done.status, 'partial')
  assert.equal(done.images.length, 1)
  assert.equal(done.pendingImages, 0)
  assert.match(done.issue, /410/)
})

test('pure text-to-image requests share a cross-card concurrency cap', async t => {
  let active = 0
  let peak = 0
  const api = await harness(t, async () => {
    peak = Math.max(peak, ++active)
    await wait(30)
    active--
    return Response.json({ data: [{ b64_json: png }] })
  })
  const jobs = Array.from({ length: 8 }, () => ({
    id: crypto.randomUUID(), url: 'https://example.test/v1/images/generations', key,
    body: { model: 'mock', prompt: 'text concurrency test' },
    promptHubsAsync: false, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
    mode: 'fixed', maxBatch: 1, target: 2,
  }))
  await Promise.all(jobs.map(job => api.send('', job)))
  await Promise.all(jobs.map(job => api.until(job.id, s => s.status === 'completed')))
  assert.ok(peak <= 10, `expected peak concurrency <= 10, got ${peak}`)
})

test('undo strips pendingTask, model helpers recognize Prompt Hubs IDs, and missing storage images degrade cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-vite-rel-'))
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  t.after(async () => {
    await vite.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { canvasGraph, restoreCanvasGraph } = await vite.ssrLoadModule('/src/canvasHistory.ts')
  const { isNanoBanana3 } = await vite.ssrLoadModule('/src/settings/channelData.ts')
  const { imageQualityOptions, supportsImageComplexity } = await vite.ssrLoadModule('/src/settings/imageModels.ts')
  const { hydrateWorkspaceData, isMissingImage, replaceAssetMissingImages, replaceProjectMissingImages } = await vite.ssrLoadModule('/src/workspaceStorage.ts')

  const pendingTask = { id: 'task-1', endpoint: 'http://127.0.0.1:23211/api/image-tasks', settings: {} }
  const before = {
    id: 'canvas-1', type: 'canvas', name: 'Test',
    imageNodes: [
      { id: 'deleted-card', x: 0, y: 0, pendingTask },
      { id: 'live-card', x: 100, y: 0, pendingTask },
    ],
  }
  const afterDelete = { ...before, imageNodes: [before.imageNodes[1]] }
  const restored = restoreCanvasGraph(afterDelete, canvasGraph(before))
  assert.equal(restored.imageNodes.find(n => n.id === 'deleted-card').pendingTask, undefined)
  assert.equal(restored.imageNodes.find(n => n.id === 'live-card').pendingTask, pendingTask)

  assert.equal(isNanoBanana3('nano-banana-3'), true)
  assert.equal(isNanoBanana3('gemini-nano-banana-3'), true)
  assert.equal(isNanoBanana3('nano-banana-2'), false)
  assert.deepEqual(imageQualityOptions({ id: 'gpt-image2', nativeGemini: false }), ['自动', '低', '标准', '高'])
  assert.equal(supportsImageComplexity({ id: 'gpt-image-2.6-sunburst1k2k4k', nativeGemini: false }), true)
  assert.deepEqual(imageQualityOptions({ id: 'gpt-image-2.6-sunburst1k2k4k', nativeGemini: false }), ['自动', '低', '标准', '高', '超高', '极致'])

  // Missing one blob in IndexedDB must degrade to a placeholder without breaking workspace loading.
  const okBlob = new Blob([Buffer.from(png, 'base64')], { type: 'image/png' })
  const images = new Map([['img-ok', { id: 'img-ok', blob: okBlob }]])
  const { data, missingIds } = hydrateWorkspaceData({
    data: {
      projects: [{
        id: 'c1', type: 'canvas', name: '画布',
        imageNodes: [
          { id: 'n1', x: 0, y: 0, results: [{ imageId: 'img-ok' }, { imageId: 'img-missing' }] },
          { id: 'n2', x: 100, y: 0, resultBatches: [{ taskId: 't1', order: 1, results: [{ imageId: 'img-missing' }] }] },
        ],
      }, { id: 'untouched', type: 'canvas', name: '未编辑', updatedAt: 42, cover: { imageId: 'img-ok' } }],
      imageAssets: [{ id: 'image:img-missing', type: 'image', source: { imageId: 'img-missing' }, name: '收藏图', project: '画布', savedAt: 1 }],
      activeId: 'c1', openIds: ['c1'], folderId: null, filter: 'recent',
      views: { assets: 'grid', projects: 'grid' }, minimapOpen: false, nextId: 2,
    },
  }, images)
  assert.deepEqual([...missingIds], ['img-missing'])
  const [first, second] = data.projects[0].imageNodes[0].results
  assert.equal(first.blob, okBlob)
  assert.equal(isMissingImage(first), false)
  assert.equal(second.id, 'img-missing')
  assert.equal(second.blob.type, 'image/svg+xml')
  assert.equal(isMissingImage(second), true)
  assert.equal(isMissingImage(data.imageAssets[0].source), true)
  // A freshly re-downloaded image with the same ID must NOT be flagged as missing and must replace all shared placeholders.
  const repaired = { id: 'img-missing', blob: okBlob }
  assert.equal(isMissingImage(repaired), false)
  const repairedMap = new Map([['img-missing', repaired]])
  const nextProjects = replaceProjectMissingImages(data.projects, repairedMap)
  const nextAssets = replaceAssetMissingImages(data.imageAssets, repairedMap)
  assert.equal(nextProjects[0].imageNodes[0].results[1], repaired)
  assert.equal(nextProjects[0].imageNodes[1].resultBatches[0].results[0], repaired)
  assert.equal(nextProjects[1], data.projects[1], 'Unrelated canvas must retain its identity for edit tracking')
  assert.equal(replaceProjectMissingImages(nextProjects, repairedMap), nextProjects)
  assert.equal(nextAssets[0].source, repaired)
})

test('variable mode tracks consumed slots across lost downloads without duplicate calls or slot collisions', async t => {
  for (const target of [2, 3]) {
    await t.test(`target=${target}`, async sub => {
      let posts = 0
      const api = await harness(sub, (url, options, version) => {
        if (url === 'https://example.test/gone.png') return new Response('gone', { status: 410 })
        if (options.method === 'POST') {
          posts++
          return Response.json({ task_id: 'task_' + posts, status: 'queued' }, { status: 202 })
        }
        const id = url.split('/').at(-1)
        if (id === 'task_1') {
          return Response.json({ status: 'completed', data: [{ url: 'https://example.test/gone.png' }] })
        }
        if (version === 1 && id === 'task_2') {
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
        }
        return Response.json({ status: 'completed', data: [{ b64_json: png }] })
      })
      const job = {
        id: crypto.randomUUID(), url: promptHubsEndpoint, key,
        body: { model: 'nano-banana-3', n: 1, prompt: 'variable slot test ' + target },
        promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
        mode: 'variable', maxBatch: 1, target,
      }
      assert.equal((await api.send('', job)).status, 202)
      await api.until(job.id, s => s.calls.filter(c => c.remoteId).length === 2 && s.images.length === 0)
      await wait(20)
      assert.equal((await api.restart(job.id)).status, 'recovering')
      assert.equal((await api.send('/' + job.id + '/recover', { model: 'nano-banana-3', key })).status, 202)
      if (target === 2) {
        const done = await api.until(job.id, s => !['running', 'recovering', 'saving'].includes(s.status))
        assert.equal(done.status, 'partial')
        assert.equal(done.remaining, undefined)
        assert.deepEqual(done.images.map(image => image.index), [1])
        assert.equal(posts, 2)
        assert.ok(done.calls.every(call => call.saved))
      } else {
        const paused = await api.until(job.id, s => s.status === 'paused')
        assert.equal(paused.remaining, 1)
        assert.deepEqual(paused.images.map(image => image.index), [1])
        assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 1 })).status, 202)
        const done = await api.until(job.id, s => !['running', 'recovering', 'saving'].includes(s.status))
        assert.equal(done.status, 'partial')
        assert.deepEqual(done.images.map(image => image.index), [1, 2])
        assert.deepEqual(done.calls.map(call => call.slot), [0, 1, 2])
        assert.ok(done.calls.every(call => call.saved))
        assert.equal(posts, 3)
      }
    })
  }
})

test('active background image caching yields to /recover and /continue without dropping the task', async t => {
  await t.test('/recover while launchCache is actively downloading a pending URL', async sub => {
    let posts = 0
    let allowSlow = false
    let cacheAborted = false
    let cacheStarted
    const waitCacheStarted = new Promise(resolve => { cacheStarted = resolve })
    const api = await harness(sub, (url, options, version) => {
      if (url === 'https://example.test/slow.png') {
        if (version === 1) return new Response('unavailable', { status: 503 })
        if (!allowSlow) {
          cacheStarted()
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
            cacheAborted = true
            reject(options.signal.reason)
          }))
        }
        return new Response(Buffer.from(png, 'base64'), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (options.method === 'POST') {
        posts++
        return Response.json({ task_id: 'task_' + posts, status: 'queued' }, { status: 202 })
      }
      const id = url.split('/').at(-1)
      if (id === 'task_1') return Response.json({ status: 'completed', data: [{ url: 'https://example.test/slow.png' }] })
      if (version === 1 && id === 'task_2') {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
      }
      return Response.json({ status: 'completed', data: [{ b64_json: png }] })
    })
    const job = {
      id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'cache yield recover' },
      promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
      mode: 'fixed', maxBatch: 1, target: 2,
    }
    assert.equal((await api.send('', job)).status, 202)
    await api.until(job.id, s => s.calls.filter(c => c.remoteId).length === 2 && s.pendingImages === 1)
    await wait(20)
    const restarted = await api.restart(job.id)
    assert.equal(restarted.status, 'recovering')
    await waitCacheStarted
    const recoverReply = await api.send('/' + job.id + '/recover', { model, key })
    assert.equal(recoverReply.status, 202)
    assert.equal(cacheAborted, true)
    allowSlow = true
    const done = await api.until(job.id, s => s.status === 'completed')
    assert.deepEqual(done.images.map(image => image.index), [0, 1])
    assert.equal(posts, 2)
  })

  await t.test('/continue while launchCache is actively downloading a pending URL', async sub => {
    let posts = 0
    let allowSlow = false
    let cacheAborted = false
    let cacheStarted
    const waitCacheStarted = new Promise(resolve => { cacheStarted = resolve })
    const api = await harness(sub, (url, options, version) => {
      if (url === 'https://example.test/slow.png') {
        if (version === 1) return new Response('unavailable', { status: 503 })
        if (!allowSlow) {
          cacheStarted()
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
            cacheAborted = true
            reject(options.signal.reason)
          }))
        }
        return new Response(Buffer.from(png, 'base64'), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (options.method === 'POST') {
        posts++
        return Response.json({ task_id: 'task_' + posts, status: 'queued' }, { status: 202 })
      }
      const id = url.split('/').at(-1)
      if (id === 'task_1') return Response.json({ status: 'completed', data: [{ url: 'https://example.test/slow.png' }] })
      if (version === 1 && id === 'task_2') {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
      }
      return Response.json({ status: 'completed', data: [{ b64_json: png }] })
    })
    const job = {
      id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'cache yield continue' },
      promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
      mode: 'fixed', maxBatch: 1, target: 2,
    }
    assert.equal((await api.send('', job)).status, 202)
    await api.until(job.id, s => s.calls.some(c => c.saved) && s.pendingImages === 1)
    await wait(20)
    // Simulate a restart where call 1 has its uncached URL receipt and call 2 was never sent.
    const saved = JSON.parse(await readFile(api.file(job.id), 'utf8'))
    await writeFile(api.file(job.id), JSON.stringify({
      ...saved, status: 'running', images: saved.images.slice(0, 1), calls: saved.calls.filter(c => c.saved),
    }))
    const restarted = await api.restart(job.id)
    assert.equal(restarted.status, 'paused')
    assert.equal(restarted.remaining, 1)
    await waitCacheStarted
    const continueReply = await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 1 })
    assert.equal(continueReply.status, 202)
    assert.equal(cacheAborted, true)
    allowSlow = true
    const done = await api.until(job.id, s => s.status === 'completed')
    assert.deepEqual(done.images.map(image => image.index), [0, 1])
  })

  await t.test('invalid /recover (wrong model) returns 409 without interrupting cache', async sub => {
    let posts = 0
    let releaseDownload
    let cacheAborted = false
    let cacheStarted
    const waitCacheStarted = new Promise(resolve => { cacheStarted = resolve })
    const waitRelease = new Promise(resolve => { releaseDownload = resolve })
    const api = await harness(sub, async (url, options, version) => {
      if (url === 'https://example.test/slow.png') {
        if (version === 1) return new Response('unavailable', { status: 503 })
        cacheStarted()
        await new Promise((resolve, reject) => {
          waitRelease.then(resolve)
          options.signal.addEventListener('abort', () => {
            cacheAborted = true
            reject(options.signal.reason)
          })
        })
        return new Response(Buffer.from(png, 'base64'), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (options.method === 'POST') {
        posts++
        return Response.json({ task_id: 'task_' + posts, status: 'queued' }, { status: 202 })
      }
      const id = url.split('/').at(-1)
      if (id === 'task_1') return Response.json({ status: 'completed', data: [{ url: 'https://example.test/slow.png' }] })
      if (version === 1 && id === 'task_2') {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
      }
      return Response.json({ status: 'completed', data: [{ b64_json: png }] })
    })
    const job = {
      id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'reject recover before yield' },
      promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
      mode: 'fixed', maxBatch: 1, target: 2,
    }
    assert.equal((await api.send('', job)).status, 202)
    await api.until(job.id, s => s.calls.filter(c => c.remoteId).length === 2 && s.pendingImages === 1)
    await wait(20)
    assert.equal((await api.restart(job.id)).status, 'recovering')
    await waitCacheStarted
    assert.equal((await api.send('/' + job.id + '/recover', { model: 'nano-banana-3', key })).status, 409)
    assert.equal(cacheAborted, false)
    releaseDownload()
    await api.until(job.id, s => s.pendingImages === 0)
    assert.equal((await api.send('/' + job.id + '/recover', { model, key })).status, 202)
    const done = await api.until(job.id, s => s.status === 'completed')
    assert.deepEqual(done.images.map(image => image.index), [0, 1])
    assert.equal(posts, 2)
  })

  await t.test('invalid /continue (wrong remaining) returns 409 without interrupting cache', async sub => {
    let posts = 0
    let releaseDownload
    let cacheAborted = false
    let cacheStarted
    const waitCacheStarted = new Promise(resolve => { cacheStarted = resolve })
    const waitRelease = new Promise(resolve => { releaseDownload = resolve })
    const api = await harness(sub, async (url, options, version) => {
      if (url === 'https://example.test/slow.png') {
        if (version === 1) return new Response('unavailable', { status: 503 })
        cacheStarted()
        await new Promise((resolve, reject) => {
          waitRelease.then(resolve)
          options.signal.addEventListener('abort', () => {
            cacheAborted = true
            reject(options.signal.reason)
          })
        })
        return new Response(Buffer.from(png, 'base64'), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (options.method === 'POST') {
        posts++
        return Response.json({ task_id: 'task_' + posts, status: 'queued' }, { status: 202 })
      }
      const id = url.split('/').at(-1)
      if (id === 'task_1') return Response.json({ status: 'completed', data: [{ url: 'https://example.test/slow.png' }] })
      if (version === 1 && id === 'task_2') {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
      }
      return Response.json({ status: 'completed', data: [{ b64_json: png }] })
    })
    const job = {
      id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'reject continue before yield' },
      promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
      mode: 'fixed', maxBatch: 1, target: 2,
    }
    assert.equal((await api.send('', job)).status, 202)
    await api.until(job.id, s => s.calls.some(c => c.saved) && s.pendingImages === 1)
    await wait(20)
    const saved = JSON.parse(await readFile(api.file(job.id), 'utf8'))
    await writeFile(api.file(job.id), JSON.stringify({
      ...saved, status: 'running', images: saved.images.slice(0, 1), calls: saved.calls.filter(c => c.saved),
    }))
    const restarted = await api.restart(job.id)
    assert.equal(restarted.status, 'paused')
    assert.equal(restarted.remaining, 1)
    await waitCacheStarted
    assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 2 })).status, 409)
    assert.equal(cacheAborted, false)
    releaseDownload()
    await api.until(job.id, s => s.pendingImages === 0)
    assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 1 })).status, 202)
    const done = await api.until(job.id, s => s.status === 'completed')
    assert.deepEqual(done.images.map(image => image.index), [0, 1])
  })

  await t.test('DELETE during launchCache on a read-only task dir does not crash or leak active', async sub => {
    let posts = 0
    let allowSlow = false
    let cacheAborted = false
    let cacheStarted
    const waitCacheStarted = new Promise(resolve => { cacheStarted = resolve })
    const api = await harness(sub, (url, options, version) => {
      if (url === 'https://example.test/slow.png') {
        if (version === 1) return new Response('unavailable', { status: 503 })
        if (!allowSlow) {
          cacheStarted()
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
            cacheAborted = true
            reject(options.signal.reason)
          }))
        }
        return new Response(Buffer.from(png, 'base64'), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (options.method === 'POST') {
        posts++
        return Response.json({ task_id: 'task_' + posts, status: 'queued' }, { status: 202 })
      }
      const id = url.split('/').at(-1)
      if (id === 'task_1') return Response.json({ status: 'completed', data: [{ url: 'https://example.test/slow.png' }] })
      if (version === 1 && id === 'task_2') {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)))
      }
      return Response.json({ status: 'completed', data: [{ b64_json: png }] })
    })
    const job = {
      id: crypto.randomUUID(), url: promptHubsEndpoint, key, body: { model, n: 1, prompt: 'readonly delete cache' },
      promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
      mode: 'fixed', maxBatch: 1, target: 2,
    }
    assert.equal((await api.send('', job)).status, 202)
    await api.until(job.id, s => s.calls.filter(c => c.remoteId).length === 2 && s.pendingImages === 1)
    await wait(20)
    assert.equal((await api.restart(job.id)).status, 'recovering')
    await waitCacheStarted
    const taskDir = join(api.file(job.id), '..')
    let unhandled = null
    const onUnhandled = reason => { unhandled = reason }
    process.on('unhandledRejection', onUnhandled)
    sub.after(async () => {
      process.off('unhandledRejection', onUnhandled)
      await chmod(taskDir, 0o700).catch(() => {})
    })
    await chmod(taskDir, 0o500)
    assert.equal((await api.send('/' + job.id, undefined, 'DELETE')).status, 200)
    await wait(50)
    assert.equal(cacheAborted, true)
    assert.equal(unhandled, null)
    assert.equal((await api.send('')).status, 200)
    await chmod(taskDir, 0o700)
    allowSlow = true
    const cached = await api.until(job.id, s => s.pendingImages === 0)
    assert.deepEqual(cached.images.map(image => image.index), [0])
  })
})

test('restartedState recalculates legacy paused variable records and clears stale remaining', async t => {
  for (const [target, legacyRemaining] of [[2, 1], [4, 3]]) {
    await t.test(`target=${target}, legacyRemaining=${legacyRemaining}`, async sub => {
      let posts = 0
      const api = await harness(sub, (url, options) => {
        if (options.method === 'POST') {
          posts++
          return Response.json({ task_id: 'new_' + posts, status: 'queued' }, { status: 202 })
        }
        return Response.json({ status: 'completed', data: [{ b64_json: png }] })
      })
      const job = {
        id: crypto.randomUUID(), url: promptHubsEndpoint, key,
        body: { model: 'nano-banana-3', n: 1, prompt: 'legacy paused ' + target },
        promptHubsAsync: true, gemini: false, references: [], referenceLimit: 2, hasReferences: false,
        mode: 'variable', maxBatch: 1, target,
      }
      // Seed a live task directory and overwrite it with a pre-fix paused journal where image 0 failed and image 1 recovered.
      assert.equal((await api.send('', job)).status, 202)
      await api.until(job.id, s => s.status === 'completed')
      posts = 0
      const seed = JSON.parse(await readFile(api.file(job.id), 'utf8'))
      for (const idx of [0, 2, 3]) await rm(join(api.file(job.id), '..', String(idx)), { force: true })
      await writeFile(api.file(job.id), JSON.stringify({
        ...seed,
        finishedAt: undefined,
        status: 'paused',
        remaining: legacyRemaining,
        issue: '还有 ' + legacyRemaining + ' 张未提交，已暂停。',
        images: [{ index: 1, mime: 'image/png' }],
        cacheFailed: true,
        cacheFailureIssue: '图片下载链接已失效（HTTP 410）',
        calls: [
          { startedAt: 1, requested: 1, slot: 0, idempotencyKey: job.id + '-1', remoteId: 'old_1', received: 1, saved: true },
          { startedAt: 2, requested: 1, slot: 1, idempotencyKey: job.id + '-2', remoteId: 'old_2', received: 1, saved: true, recoveries: 1 },
        ],
      }))
      const restarted = await api.restart(job.id)
      if (target === 2) {
        assert.equal(restarted.status, 'partial')
        assert.equal(restarted.remaining, undefined)
        assert.equal('remaining' in restarted, false)
        assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 1 })).status, 409)
        const after = await api.state(job.id)
        assert.equal(after.status, 'partial')
        assert.equal(after.remaining, undefined)
        assert.equal(posts, 0)
      } else {
        assert.equal(restarted.status, 'paused')
        assert.equal(restarted.remaining, 2)
        assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 3 })).status, 409)
        assert.equal((await api.send('/' + job.id + '/continue', { ...job, confirmRemaining: 2 })).status, 202)
        const done = await api.until(job.id, s => s.status !== 'running' && s.status !== 'saving')
        assert.equal(done.status, 'partial')
        assert.equal(done.remaining, undefined)
        assert.deepEqual(done.images.map(image => image.index), [1, 2, 3])
        assert.equal(posts, 2)
      }
    })
  }
})

test('config export and import preserve model maxBatchSize including 0', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-vite-cfg-'))
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  const store = new Map()
  const previousStorage = globalThis.window
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: k => { store.delete(k) },
  }
  globalThis.window = { localStorage: globalThis.localStorage }
  t.after(async () => {
    if (previousStorage === undefined) delete globalThis.window
    else globalThis.window = previousStorage
    delete globalThis.localStorage
    await vite.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { serializeConfig, parseConfig, importConfig } = await vite.ssrLoadModule('/src/settings/configTransfer.ts')
  const { readChannels } = await vite.ssrLoadModule('/src/settings/channelStorage.ts')
  const { defaultPreferences } = await vite.ssrLoadModule('/src/settings/preferencesData.ts')
  const input = {
    preferences: defaultPreferences(),
    channels: [{
      id: 'ch-1', name: 'Test', protocol: 'OpenAI', address: 'https://example.test/v1', key: 'secret', enabled: true,
      models: [
        { id: 'm-zero', name: 'M0', capability: '生图', maxBatchSize: 0 },
        { id: 'm-two', name: 'M2', capability: '生图', maxBatchSize: 2 },
        { id: 'm-default', name: 'MD', capability: '生图' },
      ],
    }],
    proxy: { enabled: true, address: 'http://127.0.0.1:8788' },
    webdav: { address: '', username: '', password: '' },
  }
  const parsed = parseConfig(serializeConfig(input, false))
  assert.deepEqual(parsed.channels[0].models.map(m => m.maxBatchSize), [0, 2, undefined])
  await importConfig(parsed, false, async () => {})
  const imported = readChannels()
  assert.deepEqual(imported[0].models.map(m => m.maxBatchSize), [0, 2, undefined])
})
