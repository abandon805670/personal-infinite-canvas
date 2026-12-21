import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

let dir, vite, workspaceQueue
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'canvas-regressions-'))
  vite = await createServer({ configFile: false, cacheDir: dir, server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  ;({ workspaceQueue } = await vite.ssrLoadModule('/src/useWorkspaceAutosave.ts'))
})
after(async () => {
  await vite?.close()
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('a transient failure retries the last edit without new input', async t => {
  const writes = [], reports = []
  const queue = workspaceQueue({ save: async data => {
    writes.push(data)
    if (writes.length === 1) throw Error('temporary')
    return 0
  } }, error => reports.push(error))
  t.after(queue.detach)
  queue.markEdited()
  assert.ok(queue.dirty())
  queue.enqueue('last')
  await assert.rejects(queue.waitForSave(), /未保存/)
  assert.ok(queue.dirty())
  const stopped = new AbortController()
  const cancelled = queue.waitForRetry(stopped.signal)
  stopped.abort()
  assert.equal(await cancelled, false)
  assert.equal(await queue.waitForRetry(AbortSignal.timeout(3000)), true)
  assert.deepEqual(writes, ['last', 'last'])
  assert.deepEqual(reports, ['write', undefined])
  assert.equal(queue.dirty(), false)
})

test('rapid changes coalesce and the latest snapshot wins over a failed in-flight write', async t => {
  const first = Promise.withResolvers()
  const writes = []
  const queue = workspaceQueue({ save: async next => {
    writes.push(next.revision)
    return next.revision === 0 ? first.promise : 0
  } }, () => {})
  t.after(queue.detach)
  const start = queue.revision()
  queue.enqueue({ revision: 0 })
  const saving = queue.waitForSave()
  for (let i = 1; i <= 60; i++) queue.enqueue({ revision: i })
  assert.deepEqual(writes, [0])
  first.reject(Error('temporary'))
  await assert.rejects(saving)
  await Promise.all([queue.waitForSave(), queue.waitForSave()])
  assert.deepEqual(writes, [0, 60])
  assert.equal(queue.dirty(), false)
  assert.notEqual(queue.revision(), start)
})

test('fast storage coalesces a burst, but saves the trailing change automatically', async t => {
  const writes = []
  const queue = workspaceQueue({ save: async n => { writes.push(n); return 0 } }, () => {})
  t.after(queue.detach)
  for (let i = 1; i <= 60; i++) {
    queue.enqueue(i)
    await Promise.resolve()
    await Promise.resolve()
  }
  assert.deepEqual(writes, [1])
  await delay(250)
  assert.deepEqual(writes, [1, 60])
  assert.equal(queue.dirty(), false)
})

test('conflicting pages cannot overwrite a newer version, even on forced flush', async t => {
  const { WorkspaceConflict } = await vite.ssrLoadModule('/src/workspaceStorage.ts')
  let attempts = 0
  const queue = workspaceQueue({ save: async () => { attempts++; throw new WorkspaceConflict() } }, () => {})
  t.after(queue.detach)
  queue.enqueue(1)
  await assert.rejects(queue.waitForSave(), /另一页面/)
  queue.enqueue(2)
  await assert.rejects(queue.waitForSave(), /另一页面/)
  assert.equal(queue.dirty(), true)
  assert.equal(attempts, 1)
  assert.equal(await queue.waitForRetry(AbortSignal.timeout(500)), false)
})

const channel = { id: 'fixture', name: 'sample', protocol: 'Gemini', enabled: true, key: 'fixture',
  address: 'https://model.test/v1beta', models: [{ id: 'google/gemini-flash', name: 'text', capability: '文本' }] }
const proxy = { address: 'http://127.0.0.1:23211', enabled: true }

test('import validates all fixed choices, protocol and rate while retaining valid limits', async () => {
  const { defaultPreferences } = await vite.ssrLoadModule('/src/settings/preferencesData.ts')
  const { parseConfig, serializeConfig } = await vite.ssrLoadModule('/src/settings/configTransfer.ts')
  const config = JSON.parse(serializeConfig({ preferences: defaultPreferences(), channels: [channel],
    proxy, webdav: { address: '', username: '' } }, false))
  for (const rate of ['0.25', '1', '4']) {
    config.preferences.rate = rate
    assert.equal(parseConfig(JSON.stringify(config)).preferences.rate, rate)
  }
  for (const [key, value] of [['images', '3'], ['concurrency', '0'], ['imageSize', '5K'], ['videoSize', '5K'],
    ['voice', 'unknown'], ['audioFormat', 'unknown'], ['rate', '0.24'], ['rate', '4.1'], ['rate', 'Infinity'], ['rate', '0x2']]) {
    const invalid = { ...config, preferences: { ...config.preferences, [key]: value } }
    assert.throws(() => parseConfig(JSON.stringify(invalid)), /偏好/, key)
  }
  config.channels[0].protocol = 'unknown'
  assert.throws(() => parseConfig(JSON.stringify(config)), /渠道/)
})

test('invalid service addresses, prices and empty names never enter imported settings', async () => {
  const { defaultPreferences } = await vite.ssrLoadModule('/src/settings/preferencesData.ts')
  const { parseConfig, serializeConfig } = await vite.ssrLoadModule('/src/settings/configTransfer.ts')
  const data = JSON.parse(serializeConfig({ preferences: defaultPreferences(), channels: [channel], proxy }, false))
  const parse = (changes = {}) => parseConfig(JSON.stringify({ ...data, ...changes }))
  for (const address of ['file:///tmp', 'javascript:void(0)', 'http:example.test', 'https://login@example.test',
    'https://example.test/?token=x', 'https://example.test/#x', '   ', 'https://', 'http://foo bar']) {
    assert.throws(() => parse({ channels: [{ ...channel, address }] }), /渠道/)
    assert.throws(() => parse({ webdav: { address, username: '' } }), /WebDAV/)
  }
  assert.throws(() => parse({ channels: [{ ...channel, name: '  ' }] }), /渠道/)
  assert.throws(() => parse({ proxy: { enabled: true, address: '' } }), /代理/)
  const priced = price => parse({ channels: [{ ...channel, models: [{ ...channel.models[0], price }] }] })
  for (const value of ['-1', '-0.5', 'NaN', 'Infinity', '1e999', '0x10', '  ', 1]) assert.throws(() => priced(value))
  for (const value of ['', '0', '1.25', '1e-3']) assert.equal(priced(value).channels[0].models[0].price, value)
})

test('legacy WebDAV and script fields are neither imported nor exported, even with API keys selected', async () => {
  const { defaultPreferences } = await vite.ssrLoadModule('/src/settings/preferencesData.ts')
  const { parseConfig, serializeConfig, hasCredentials } = await vite.ssrLoadModule('/src/settings/configTransfer.ts')
  const legacy = {
    preferences: defaultPreferences(), proxy,
    webdav: { address: 'https://storage.test', username: 'unused-account', password: 'unused-pass' },
    channels: [{ ...channel, models: [{ ...channel.models[0], script: 'unused-script' }] }],
  }
  const json = serializeConfig(legacy, true)
  assert.doesNotMatch(json, /unused-/)
  const parsed = parseConfig(JSON.stringify({ ...JSON.parse(json), ...legacy }))
  assert.doesNotMatch(JSON.stringify(parsed), /unused-/)
  assert.ok(hasCredentials(parsed))
  assert.ok(!hasCredentials(parseConfig(serializeConfig(legacy, false))))
})

test('an unpaired local proxy cannot receive credentials and direct channels never get the pairing header', async t => {
  const { canvasRequest, serviceRequest } = await vite.ssrLoadModule('/src/serviceRequests.ts')
  const previous = globalThis.window
  globalThis.window = { location: { origin: 'http://localhost:5173' }, sessionStorage: { getItem: () => null } }
  t.after(() => { if (previous) globalThis.window = previous; else delete globalThis.window })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push(init); return Response.json({}) })
  assert.equal((await canvasRequest(proxy.address + '/api/image-tasks', { method: 'POST', body: '{}' })).status, 401)
  await assert.rejects(canvasRequest('https://example.test/api/image-tasks'))
  assert.equal(calls.length, 0)
  const direct = await serviceRequest({ ...proxy, enabled: false })
  await direct(new URL(channel.address))
  assert.equal(new Headers(calls[0].headers).get('X-Canvas-Session'), null)
})

test('Gemini compatible model-list endpoints retain batch options; native text requests normalize prefixes', async t => {
  const { supportsBatchSelection } = await vite.ssrLoadModule('/src/settings/channelRequests.ts')
  const { channelModelOptions, publishChannelModels } = await vite.ssrLoadModule('/src/settings/imageModels.ts')
  const { generateText } = await vite.ssrLoadModule('/src/textGeneration.ts')
  for (const suffix of ['/openai', '/openai/models', '/openai/models/']) {
    assert.equal(supportsBatchSelection({ ...channel, address: channel.address + suffix }), true)
  }
  assert.equal(supportsBatchSelection(channel), false)
  const paths = []
  const previous = globalThis.window
  globalThis.window = { location: { origin: 'http://localhost:5173' }, sessionStorage: { getItem: () => 'a'.repeat(48) } }
  t.after(() => { if (previous) globalThis.window = previous; else delete globalThis.window })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === proxy.address + '/') return Response.json({ app: 'personal-infinite-canvas', proxy: 'canvas-local-proxy', taskServiceVersion: 4 })
    if (url === proxy.address + '/api/image-tasks') return Response.json({ sessionRequired: true })
    paths.push([url, init.method])
    return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
  })
  for (const prefix of ['', 'models/', 'google/']) {
    const channels = [{ ...channel, models: [{ ...channel.models[0], id: prefix + 'gemini-flash' }] }]
    publishChannelModels(channels, proxy)
    assert.equal(await generateText(channelModelOptions(channels)[0], { prompt: 'sample', references: [] },
      new AbortController().signal, 'sample'), 'ok')
    assert.deepEqual(paths.pop(), [proxy.address + '/' + channel.address + '/models/gemini-flash:generateContent', 'POST'])
  }
})

test('reference uploads identify a bitmap without MIME, ignore disguised SVG and never fetch pending provider URLs', async t => {
  const { referenceBitmap, taskImage } = await vite.ssrLoadModule('/src/imageGeneration.ts')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  assert.equal((await referenceBitmap(new Blob([png]))).type, 'image/png')
  assert.equal(await referenceBitmap(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/png' })), undefined)
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  assert.equal(await taskImage('/api/image-tasks', 'id', { index: 0, url: 'https://images.test/pending' }, new AbortController().signal), undefined)
})

test('recalled edges retain historical inputs while new and reconnected edges use current inputs', async () => {
  const { batchUpstreamReferences } = await vite.ssrLoadModule('/src/projects.ts')
  const historical = [{ id: 'a', text: 'old' }, { id: 'b', text: 'old' }]
  const live = ['a', 'b', 'c'].map(id => ({ id, text: 'new' }))
  const draft = { settings: { upstreamReferences: historical }, connectionsAtRecall: [{ sourceId: 'a' }, { sourceId: 'b', id: 'prior' }] }
  const current = [{ sourceId: 'a' }, { sourceId: 'b', id: 'new' }, { sourceId: 'c' }]
  assert.deepEqual(batchUpstreamReferences(draft, live, current), [historical[0], live[1], live[2]])
})
