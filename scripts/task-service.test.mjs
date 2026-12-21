import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as createVite, preview } from 'vite'
import { launchFragment } from './canvas-session.mjs'
import { imageTaskPlugin, probeTaskService } from './task-service.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const script = join(repo, 'scripts/local-proxy.mjs')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const headers = { 'X-Canvas-Task': '1', 'Content-Type': 'application/json' }

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return server.address().port
}
async function unusedPort() {
  const server = createServer()
  const port = await listen(server)
  await new Promise(resolve => server.close(resolve))
  return port
}
async function until(read, ready) {
  for (let i = 0; i < 400; i++) {
    const value = await read()
    if (ready(value)) return value
    await delay(25)
  }
  assert.fail('expected state was not reached')
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  await exited
}
async function fixture(t, handler, imports = []) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-service-'))
  const root = join(dir, 'tasks')
  const port = await unusedPort()
  const upstream = createServer(handler)
  const upstreamPort = await listen(upstream)
  const children = []
  let code
  t.after(async () => {
    for (const child of children) await stop(child)
    upstream.closeAllConnections()
    await new Promise(resolve => upstream.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  function spawnService(targetPort = port) {
    const child = spawn(process.execPath, [...imports, script], { cwd: repo, env: { ...process.env, CANVAS_TASK_DIR: root, CANVAS_PROXY_PORT: String(targetPort), CANVAS_TRUSTED_MODEL_ORIGINS: 'http://127.0.0.1:' + upstreamPort }, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(child)
    child.output = ''
    child.stdout.on('data', data => { child.output += data })
    child.stderr.on('data', data => { child.output += data })
    return child
  }
  async function start() {
    const child = spawnService()
    await until(async () => {
      assert.equal(child.exitCode, null, child.output)
      return probeTaskService(port)
    }, Boolean)
    code = JSON.parse(await readFile(join(root, '.canvas-session'), 'utf8')).code
    return child
  }
  const origin = 'http://127.0.0.1:' + port
  const call = (path = '', body, method = body ? 'POST' : 'GET', host = origin) => fetch(host + '/api/image-tasks' + path, {
    method, headers: { ...headers, 'X-Canvas-Session': code }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000),
  })
  const state = async id => (await call('/' + id)).json()
  const spec = (target = 1) => ({ id: crypto.randomUUID(), url: 'http://127.0.0.1:' + upstreamPort + '/images/generations',
    key: 'private-test-key', body: { model: 'test', prompt: 'private-test-prompt' }, references: [], referenceLimit: 1, mode: 'fixed', target, maxBatch: 1 })
  return { dir, root, port, origin, upstreamPort, session: () => code, start, spawnService, call, state, spec }
}

test('the executor requires a fresh private session even without Origin and limits model forwarding', async t => {
  const received = []
  const api = await fixture(t, (req, res) => { received.push(req.headers); res.end('{}') })
  const child = await api.start()
  const old = api.session()
  if (process.platform !== 'win32') assert.equal((await stat(join(api.root, '.canvas-session'))).mode & 0o777, 0o600)
  assert.ok(!child.output.includes(old))
  assert.ok(!(await (await fetch(api.origin)).text()).includes(old))
  const tasks = api.origin + '/api/image-tasks'
  for (const method of ['GET', 'POST', 'DELETE']) {
    assert.equal((await fetch(tasks, { method, headers })).status, 401)
  }
  const origin = 'http://localhost:5173'
  const info = await (await fetch(api.origin, { headers: { origin } })).json()
  assert.ok(info.imageGeneration && !info.taskStorage && !info.pid && !info.code)
  const auth = { ...headers, origin, 'X-Canvas-Session': old, authorization: 'Bearer fixture' }
  const models = api.origin + '/http://127.0.0.1:' + api.upstreamPort + '/v1/models'
  const preflight = await fetch(models, { method: 'OPTIONS', headers: { origin } })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-canvas-session/i)
  assert.equal((await fetch(models, { headers: { origin, ...headers } })).status, 401)
  assert.equal((await fetch(models, { headers: { origin, 'X-Canvas-Session': old } })).status, 401)
  assert.equal((await fetch(models, { headers: { ...auth, origin: 'https://example.test' } })).status, 403)
  assert.equal((await fetch(api.origin + '/http://127.0.0.1:1/v1/models', { headers: auth })).status, 403)
  assert.equal((await api.call('', { ...api.spec(), url: 'http://localhost:1/images/generations' })).status, 403)
  assert.equal(received.length, 0)
  assert.equal((await fetch(models, { headers: auth })).status, 200)
  assert.equal(received.length, 1)
  assert.equal(received[0].authorization, 'Bearer fixture')
  assert.ok(!received[0]['x-canvas-session'] && !received[0]['x-canvas-task'])
  await stop(child)
  await api.start()
  assert.ok(api.session() !== old)
  assert.equal((await fetch(tasks, { headers: auth })).status, 401)
  assert.equal((await api.call()).status, 200)
})

test('Vite dev, preview and the direct proxy share one executor, including duplicate POST and cancellation', async t => {
  let count = 0
  const api = await fixture(t, (req, res) => { req.resume(); count++ })
  const child = await api.start()
  const previous = { dir: process.env.CANVAS_TASK_DIR, port: process.env.CANVAS_PROXY_PORT }
  process.env.CANVAS_TASK_DIR = api.root
  process.env.CANVAS_PROXY_PORT = String(api.port)
  const dev = await createVite({ root: repo, cacheDir: join(api.dir, 'vite'), server: { open: true, port: 0, host: '127.0.0.1', hmr: false, ws: false, watch: null } })
  const launch = dev.config.server.open
  dev.config.server.open = false // inspect the generated link without opening a browser
  await dev.listen()
  const outDir = join(api.dir, 'dist')
  await mkdir(outDir)
  await writeFile(join(outDir, 'index.html'), '<html>test</html>')
  const built = await preview({ root: repo, configFile: false, plugins: [imageTaskPlugin()], optimizeDeps: { noDiscovery: true }, build: { outDir }, preview: { port: 0, host: '127.0.0.1' } })
  t.after(async () => {
    await dev.close()
    await new Promise(resolve => built.httpServer.close(resolve))
    if (previous.dir === undefined) delete process.env.CANVAS_TASK_DIR; else process.env.CANVAS_TASK_DIR = previous.dir
    if (previous.port === undefined) delete process.env.CANVAS_PROXY_PORT; else process.env.CANVAS_PROXY_PORT = previous.port
  })
  const devOrigin = 'http://127.0.0.1:' + dev.httpServer.address().port
  const previewOrigin = 'http://127.0.0.1:' + built.httpServer.address().port
  const ticket = new URL(launch, devOrigin).hash.slice('#canvas-pair='.length)
  assert.ok(/^[a-f0-9]{48}$/.test(ticket) && ticket !== api.session())
  const redeem = origin => fetch(devOrigin + '/api/canvas-session', {
    method: 'POST', headers: { origin, 'X-Canvas-Pair': ticket },
  })
  assert.equal((await redeem('https://example.test')).status, 403)
  const result = await redeem(devOrigin)
  assert.equal(result.status, 200)
  assert.ok((await result.json()).code === api.session())
  assert.equal((await redeem(devOrigin)).status, 403)
  const nextLink = await launchFragment(dev.httpServer.address().port)
  assert.ok(nextLink.startsWith('#canvas-pair=') && !nextLink.includes(ticket))
  const reopened = await fetch(devOrigin + '/api/canvas-session', {
    method: 'POST', headers: { origin: devOrigin, 'X-Canvas-Pair': nextLink.split('=')[1] },
  })
  assert.equal(reopened.status, 200)
  for (const origin of [devOrigin, previewOrigin]) {
    assert.equal((await fetch(origin + '/api/image-tasks', { headers })).status, 401)
    const page = await (await fetch(origin)).text()
    assert.ok(!page.includes(ticket) && !page.includes(api.session()))
  }
  const incomplete = api.spec()
  await mkdir(join(api.root, incomplete.id))
  assert.equal((await api.call('', incomplete)).status, 409, 'an empty directory is not a durable submission receipt')
  assert.equal(count, 0)
  const job = api.spec()
  const replies = await Promise.all([api.call('', job, 'POST', devOrigin), api.call('', job, 'POST', previewOrigin), api.call('', job)])
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 200, 202])
  await until(() => count, value => value === 1)
  for (const host of [devOrigin, previewOrigin, api.origin]) {
    const state = await (await api.call('/' + job.id, undefined, 'GET', host)).json()
    assert.equal(state.status, 'running')
    assert.equal(state.calls.length, 1)
  }
  const duplicate = api.spawnService()
  assert.equal((await once(duplicate, 'exit'))[0], 0)
  assert.equal((await probeTaskService(api.port)).pid, child.pid)
  const alternate = await unusedPort()
  const secondOwner = api.spawnService(alternate)
  await delay(1200)
  assert.equal(await probeTaskService(alternate), undefined)
  await stop(secondOwner)
  await api.call('/' + job.id, undefined, 'DELETE', previewOrigin)
  await until(() => api.call('/' + job.id), response => response.status === 404)
  assert.equal(count, 1)
})

test('a synchronous partial result and submitted-call journal survive a real process restart', async t => {
  let count = 0
  let job
  const api = await fixture(t, async (req, res) => {
    req.resume()
    const snapshot = JSON.parse(await readFile(join(api.root, job.id, 'task.json'), 'utf8'))
    assert.ok(snapshot.calls.length > count, 'the call must be persisted before it reaches upstream')
    if (++count === 1) res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
  })
  const first = await api.start()
  job = api.spec(2)
  assert.equal((await api.call('', job)).status, 202)
  await until(() => api.state(job.id), state => state.images?.length === 1 && state.calls?.length === 2)
  await stop(first)
  const disk = await readFile(join(api.root, job.id, 'task.json'), 'utf8')
  assert.doesNotMatch(disk, /private-test|base64/)
  await api.start()
  const recovered = await api.state(job.id)
  assert.equal(recovered.status, 'partial')
  assert.match(recovered.issue, /结果未知/)
  assert.equal(recovered.images.length, 1)
  const image = await api.call('/' + job.id + '/0')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  assert.equal(count, 2, 'restart must not resubmit a synchronous paid call')
})

test('failed URL downloads retain their receipt and resume after restart without another generation', async t => {
  let online = false
  let posts = 0
  let downloads = 0
  const api = await fixture(t, (req, res) => {
    req.resume()
    if (req.url === '/asset') {
      downloads++
      assert.equal(req.headers.authorization, undefined)
      if (!online) return res.writeHead(503).end()
      return res.end(png)
    }
    posts++
    res.end(JSON.stringify({ data: [{ url: 'http://images.test:' + api.upstreamPort + '/asset' }] }))
  }, ['--import', './scripts/fixtures/image-host.mjs'])
  const first = await api.start()
  const job = api.spec()
  await api.call('', job)
  const waiting = await until(() => api.state(job.id), state => state.status === 'saving')
  assert.equal(waiting.pendingImages, 1)
  assert.deepEqual(waiting.images, [])
  assert.equal(JSON.parse(await readFile(join(api.root, job.id, 'task.json'), 'utf8')).images.length, 1)
  await stop(first)
  online = true
  await api.start()
  const completed = await until(() => api.state(job.id), state => state.status === 'completed')
  assert.equal(completed.images[0].url, undefined)
  assert.equal(completed.images[0].mime, 'image/png')
  assert.equal(posts, 1)
  assert.equal(downloads, 2)
  online = false
  assert.deepEqual(Buffer.from(await (await api.call('/' + job.id + '/0')).arrayBuffer()), png)
})

test('a stale storage lock from a crashed process can be reclaimed', async t => {
  const api = await fixture(t, (req, res) => res.end())
  await mkdir(api.root, { recursive: true })
  await mkdir(api.root + '.lock')
  const old = new Date(Date.now() - 40_000)
  await utimes(api.root + '.lock', old, old)
  await api.start()
  assert.equal((await api.call()).status, 200)
  await stat(api.root + '.lock')
})

test('restart adopts image files committed just before their journal update, even if the result URL expired', async t => {
  let requests = 0
  const api = await fixture(t, (req, res) => { requests++; res.writeHead(410).end() })
  const job = api.spec()
  const dir = join(api.root, job.id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '0'), png)
  await writeFile(join(dir, 'task.json'), JSON.stringify({ status: 'saving', resultStatus: 'completed', resultIssue: '',
    images: [{ index: 0, url: 'http://127.0.0.1:' + api.upstreamPort + '/expired' }], calls: [], target: 1 }))
  const bytesOnly = api.spec(2)
  const secondDir = join(api.root, bytesOnly.id)
  await mkdir(secondDir)
  await writeFile(join(secondDir, '0'), png)
  await writeFile(join(secondDir, 'task.json'), JSON.stringify({ status: 'running', mode: 'fixed', target: 2,
    images: [], calls: [{ slot: 0, requested: 1 }, { slot: 1, requested: 1 }] }))
  await api.start()
  const recovered = await api.state(job.id)
  assert.equal(recovered.status, 'completed')
  assert.deepEqual(recovered.images, [{ index: 0, mime: 'image/png' }])
  const partial = await api.state(bytesOnly.id)
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.images, [{ index: 0, mime: 'image/png' }])
  assert.equal(requests, 0)
})

test('starting Vite automatically starts a persistent backend, and the stop command releases it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-autostart-'))
  const port = await unusedPort()
  const before = { dir: process.env.CANVAS_TASK_DIR, port: process.env.CANVAS_PROXY_PORT }
  process.env.CANVAS_TASK_DIR = join(dir, 'tasks')
  process.env.CANVAS_PROXY_PORT = String(port)
  let dev
  let identity
  try {
    dev = await createVite({ root: repo, cacheDir: join(dir, 'vite'), optimizeDeps: { noDiscovery: true }, server: { port: 0, host: '127.0.0.1', hmr: false, ws: false, watch: null } })
    await dev.listen()
    identity = await probeTaskService(port)
    assert.equal(identity.taskServiceVersion, 4)
    assert.ok(identity.pid > 1)
    await dev.close()
    dev = undefined
    assert.equal((await probeTaskService(port)).pid, identity.pid, 'closing Vite must not stop the executor')
    const command = spawn(process.execPath, [join(repo, 'scripts/stop-proxy.mjs')], { env: process.env, stdio: 'ignore' })
    assert.equal((await once(command, 'exit'))[0], 0)
    assert.equal(await probeTaskService(port), undefined, 'stop must wait for the port to be released')
    await assert.rejects(stat(join(dir, 'tasks.lock')), { code: 'ENOENT' })
  } finally {
    await dev?.close()
    identity ||= await probeTaskService(port).catch(() => undefined)
    if (identity?.pid) { try { process.kill(identity.pid, 'SIGTERM') } catch {} }
    if (before.dir === undefined) delete process.env.CANVAS_TASK_DIR; else process.env.CANVAS_TASK_DIR = before.dir
    if (before.port === undefined) delete process.env.CANVAS_PROXY_PORT; else process.env.CANVAS_PROXY_PORT = before.port
    await rm(dir, { recursive: true, force: true })
  }
})

test('incompatible task port keeps editing available without forwarding jobs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-busy-'))
  let submissions = 0
  const other = createServer((req, res) => {
    if (req.method === 'POST') submissions++
    res.end(JSON.stringify({ proxy: 'other' }))
  })
  const previous = { dir: process.env.CANVAS_TASK_DIR, port: process.env.CANVAS_PROXY_PORT }
  let dev
  t.after(async () => {
    await dev?.close()
    await new Promise(resolve => other.close(resolve))
    if (previous.dir === undefined) delete process.env.CANVAS_TASK_DIR; else process.env.CANVAS_TASK_DIR = previous.dir
    if (previous.port === undefined) delete process.env.CANVAS_PROXY_PORT; else process.env.CANVAS_PROXY_PORT = previous.port
    await rm(dir, { recursive: true, force: true })
  })
  process.env.CANVAS_TASK_DIR = join(dir, 'tasks')
  process.env.CANVAS_PROXY_PORT = String(await listen(other))
  dev = await createVite({ root: repo, cacheDir: join(dir, 'vite'), configFile: false, plugins: [imageTaskPlugin()], optimizeDeps: { noDiscovery: true },
    server: { port: await unusedPort(), host: '127.0.0.1', hmr: false, ws: false, watch: null } })
  await dev.listen()
  const base = dev.resolvedUrls.local[0]
  assert.equal((await fetch(base)).status, 200)
  const response = await fetch(base + 'api/image-tasks', { method: 'POST', headers, body: '{}' })
  assert.equal(response.status, 503)
  assert.equal(submissions, 0)
})
