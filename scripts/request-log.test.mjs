import { imageTransport } from './image-download.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as createVite } from 'vite'
import { channelError, networkCode } from './request-diagnostics.mjs'

test('diagnostics preserve failure codes without keeping credentials or image payloads', () => {
  const info = channelError({ error: { code: 429, message:
    'rate limited private-credential Authorization: Bearer test-secret sk-abcdef data:image/png;base64,AAAA https://example.test/?token=private' } }, 'private-credential')
  assert.match(info, /429.*rate limited/)
  assert.doesNotMatch(info, /private|test-secret|sk-abcdef|base64|AAAA/)
  assert.equal(networkCode({ cause: { code: 'ECONNRESET' } }), 'ECONNRESET')
  assert.equal(networkCode({ name: 'TimeoutError' }), 'TIMEOUT')
  assert.equal(networkCode(new Error('fetch failed')), '')
})

test('image tasks retain per-call diagnostics for HTTP errors, dropped connections and partial batches', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-log-task-'))
  process.env.CANVAS_TASK_DIR = dir
  const { imageTasks } = await import('./image-tasks.mjs')
  const server = createServer((req, res) => imageTasks(req, res, () => {
    req.resume()
    if (req.url === '/picture') return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
    if (req.url.startsWith('/disconnected/')) return req.socket.destroy()
    if (req.url.startsWith('/partial/')) return res.end(JSON.stringify({ data: [{ url: 'https://images.test/picture' }] }))
    res.writeHead(429)
    res.end(JSON.stringify({ error: { code: 'limit', message: 'Slow down private-credential' } }))
  }))
  t.after(async () => {
    server.close()
    delete process.env.CANVAS_TASK_DIR
    await rm(dir, { recursive: true, force: true })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  process.env.CANVAS_TRUSTED_MODEL_ORIGINS = origin
  t.after(() => { delete process.env.CANVAS_TRUSTED_MODEL_ORIGINS })
  t.mock.method(imageTransport, 'get', (url, signal) => fetch(origin + url.pathname, { signal }))
  const endpoint = origin + '/api/image-tasks'
  const headers = { 'X-Canvas-Task': '1', 'Content-Type': 'application/json' }
  async function run(path) {
    const id = crypto.randomUUID()
    const signal = AbortSignal.timeout(5000)
    const spec = { id, url: origin + '/' + path + '/images/generations', key: 'private-credential',
      body: { prompt: 'private-prompt' }, references: [], referenceLimit: 1, mode: 'fixed', maxBatch: 2, target: 2 }
    const response = await fetch(endpoint, { method: 'POST', headers, signal, body: JSON.stringify(spec) })
    assert.equal(response.status, 202)
    let state
    do {
      await delay(10)
      state = await (await fetch(endpoint + '/' + id, { headers, signal })).json()
    } while (state.status === 'running')
    assert.doesNotMatch(JSON.stringify(state), /private-/)
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].requested, 2)
    assert.ok(state.calls[0].duration >= 0)
    return state
  }
  const denied = await run('limited')
  assert.equal(denied.calls[0].http, 429)
  assert.match(denied.calls[0].error, /limit.*Slow down/)
  const dropped = await run('disconnected')
  assert.equal(dropped.status, 'failed')
  assert.match(dropped.calls[0].code, /UND_ERR_SOCKET|ECONNRESET/)
  const partial = await run('partial')
  assert.equal(partial.status, 'partial')
  assert.equal(partial.calls[0].received, 1)
})

test('local history works without IndexedDB, caps at 500 and never restores cleared tasks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-log-store-'))
  const vite = await createVite({ configFile: false, cacheDir: dir, server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  t.after(async () => { await vite.close(); await rm(dir, { recursive: true, force: true }) })
  const store = await vite.ssrLoadModule('/src/requestLogStore.ts')
  const { recordParameters, requestSummary } = await vite.ssrLoadModule('/src/requestLog.ts')
  const entries = () => store.getRequestLogs().entries
  for (let i = 0; i < 503; i++) await store.addRequest({ id: String(i), startedAt: i, status: 'running' })
  assert.equal(entries().length, 500)
  assert.equal(entries().at(-1).id, '3')
  recordParameters('502', { contents: [{ parts: [{ text: '拆图层' }, { inlineData: { data: 'private-image' } }] }],
    generationConfig: { imageConfig: { imageSize: '4K' } }, headers: { Authorization: 'private-header' } }, 'test', '本地代理', true)
  await store.updateRequest('502', { status: 'failed', calls: [{ code: 'ECONNRESET' }] })
  assert.equal(entries()[0].kind, '图层拆分')
  assert.equal(entries()[0].prompt, '拆图层')
  assert.match(entries()[0].parameters, /4K/)
  assert.doesNotMatch(entries()[0].parameters, /private-/)
  assert.match(requestSummary(entries()[0]), /重置/)
  await store.clearRequestLogs()
  await store.updateRequest('501', { status: 'completed' })
  assert.equal(entries().length, 0)
})
