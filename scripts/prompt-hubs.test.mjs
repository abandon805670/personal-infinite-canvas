import { imageTransport } from './image-download.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import timers, { setTimeout as delay } from 'node:timers/promises'
import { createServer as createVite } from 'vite'
import { promptHubsEndpoint, promptHubsImages } from './prompt-hubs.mjs'
import { promptHubsModels } from './prompt-hubs-models.mjs'

const provider = 'https://newapi.prompt-hubs.com'
const key = 'private-credential'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const ref = { name: 'ref.png', source: { blob: new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }) } }
const draft = { prompt: 'test', count: '1', ratio: '3:4', resolution: '4K', thinkingLevel: '高', references: [] }

test('Prompt Hubs GPT Image and Nano Banana through the local task service', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-async-'))
  process.env.CANVAS_TASK_DIR = dir
  const { imageTasks } = await import('./image-tasks.mjs')
  const server = createServer((req, res) => imageTasks(req, res, () => res.writeHead(404).end()))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  t.after(async () => {
    server.close()
    await vite.close()
    delete process.env.CANVAS_TASK_DIR
    delete globalThis.window
    await rm(dir, { recursive: true, force: true })
  })
  const { prepareImageTask, taskHeaders, taskImage } = await vite.ssrLoadModule('/src/imageGeneration.ts')
  const { originalInputs, loggedOriginals, fetchLoggedOriginal } = await vite.ssrLoadModule('/src/imageRecovery.ts')
  const { publishChannelModels, channelModelOptions } = await vite.ssrLoadModule('/src/settings/imageModels.ts')
  const { recordParameters, runningTaskStatus } = await vite.ssrLoadModule('/src/requestLog.ts')
  const store = await vite.ssrLoadModule('/src/requestLogStore.ts')
  globalThis.window = { sessionStorage: { getItem: () => 'a'.repeat(48) }, location: { origin } }
  const localFetch = globalThis.fetch
  const legacy = 'http://127.0.0.1:23211'
  const calls = []
  let reply, bananaOnly = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).origin === origin) return localFetch(url, init)
    if (new URL(url).origin === legacy) return Response.json({ imageTasks: true, detectsImageFormats: true, promptHubsAsync: bananaOnly })
    if (url === 'https://example.test/layer.png') {
      assert.equal(init.headers, undefined, 'result download must not forward the channel credential')
      return new Response(Buffer.from(png, 'base64'))
    }
    calls.push({ url, ...init })
    return reply(url, init)
  })
  t.mock.method(imageTransport, 'get', (url, signal) => fetch(url.href, { signal }))
  const prepare = (settings = draft, address = provider, id = 'gemini-nano-banana-3', protocol = 'Gemini') => {
    const channels = [{ id: 'mock', enabled: true, key, address, protocol, models: [{ id, capability: '生图' }] }]
    publishChannelModels(channels, { enabled: true, address: legacy })
    return prepareImageTask(channelModelOptions(channels)[0], settings, AbortSignal.timeout(5000), 1)
  }
  async function submit({ endpoint, spec }) {
    const response = await fetch(endpoint, { headers: taskHeaders, method: 'POST', body: JSON.stringify(spec) })
    assert.ok([200, 202].includes(response.status))
    const signal = AbortSignal.timeout(5000)
    return async predicate => {
      while (true) {
        await delay(10)
        const state = await (await fetch(endpoint + '/' + spec.id, { headers: taskHeaders, signal })).json()
        if (state.status !== 'running' || predicate?.(state)) return state
      }
    }
  }

  await t.test('limits routing to the two families on this provider and skips obsolete services', async () => {
    const { spec, endpoint } = await prepare()
    assert.equal(endpoint, origin + '/api/image-tasks')
    assert.equal(spec.url, provider + '/v1/images/generations')
    assert.equal(spec.gemini, false)
    assert.deepEqual(spec.body, { model: 'nano-banana-3', n: 1, prompt: 'test', resolution: '4k', size: '3:4', thinking_level: 'high' })
    const other = await prepare(draft, provider, 'gemini-unrelated')
    assert.equal(other.spec.gemini, true)
    assert.equal(other.spec.promptHubsAsync, false)
    assert.equal((await prepare(draft, provider + '.example')).spec.promptHubsAsync, false)
    assert.equal((await prepare(draft, provider + '/custom', 'gpt-image-2', 'OpenAI')).spec.promptHubsAsync, false)
    assert.equal((await prepare(draft, provider, 'flux-2-pro', 'OpenAI')).spec.promptHubsAsync, false)
    assert.equal((await prepare(draft, provider, 'mj-v7', 'OpenAI')).spec.promptHubsAsync, false)
    bananaOnly = true
    assert.equal((await prepare(draft, provider, 'gemini-nano-banana-2.1')).endpoint, endpoint)
    assert.equal((await prepare(draft, provider, 'gpt-image-2.6-sunburst', 'OpenAI')).endpoint, endpoint)
    bananaOnly = false
    const openai = await prepare({ ...draft, resolution: '8K', ratio: '自适应', references: [ref, ref] }, provider + '/v1', 'nano-banana-3', 'OpenAI')
    assert.equal(openai.spec.url, spec.url)
    assert.equal(openai.spec.body.resolution, '8k')
    assert.equal(openai.spec.body.size, 'auto')
    assert.deepEqual(openai.spec.body.images, Array(2).fill('data:image/png;base64,' + png))
    window.location.origin = legacy
    await assert.rejects(prepare(), /异步生图/)
    window.location.origin = origin
    assert.equal(calls.length, 0)
  })

  await t.test('two completed calls in a failed log can each be downloaded without a new generation', async () => {
    const channels = [{ id: 'hubs', enabled: true, name: '卡藏', key, address: provider, protocol: 'Gemini',
      models: [{ id: 'gemini-nano-banana-3', capability: '生图' }] }]
    const models = channelModelOptions(channels)
    publishChannelModels(channels, { enabled: true, address: legacy })
    const entry = { status: 'failed', channel: '卡藏', modelId: 'nano-banana-3', kind: '图片生成',
      calls: ['task_first', 'task_second'].map(remoteId => ({ remoteId, remoteStatus: 'completed', received: 1 })) }
    assert.deepEqual(loggedOriginals(entry).map(i => i.index), [0, 0])
    assert.deepEqual(loggedOriginals({ ...entry, status: 'running' }), [])
    assert.deepEqual(loggedOriginals({ ...entry, calls: [{ ...entry.calls[0], remoteId: '../invalid' }] }), [])
    const get = (position, value = entry) => fetchLoggedOriginal(value, position, models)
    await assert.rejects(get(0, { ...entry, channel: 'wrong' }), /原卡藏渠道/)
    await assert.rejects(get(2), /没有可查询/)
    assert.equal(calls.length, 0)
    reply = url => Response.json({ status: 'completed', data: [url.endsWith('first')
      ? { b64_json: png, url: 'http://127.0.0.1/private' } : { url: 'https://example.test/layer.png' }] })
    for (const pos of [0, 1]) {
      const result = await get(pos)
      assert.equal(result.type, 'image/png')
      assert.equal(Buffer.from(await result.arrayBuffer()).toString('base64'), png)
    }
    assert.deepEqual(calls.map(call => call.url), entry.calls.map(c => provider + '/v1/tasks/' + c.remoteId))
    assert.ok(calls.every(c => c.method === 'GET' && c.headers.authorization === 'Bearer ' + key && c.redirect === 'error'))
    calls.length = 0
    reply = () => Response.json({ status: 'completed', data: [{ url: 'http://127.0.0.1/secret' }] })
    await assert.rejects(get(0), /公网/)
    reply = () => Response.json({ error: key }, { status: 410 })
    await assert.rejects(get(1), /过期/)
    reply = () => Response.json({ error: key }, { status: 401 })
    await assert.rejects(get(1), /生成时的卡藏渠道/)
    const invalid = await localFetch(origin + '/api/image-tasks/redownload', { method: 'POST', headers: taskHeaders,
      body: JSON.stringify({ remoteId: 'task_x/next', index: 0, key }) })
    assert.equal(invalid.status, 400)
    assert.equal(calls.length, 3)
    assert.ok(calls.every(c => c.method === 'GET'))
    calls.length = 0
  })

  await t.test('continuation preserves the original order of uploaded images, connected images and text', () => {
    const upload = { ...ref, id: 'a' }
    const linked = { ...ref, id: 'b' }
    const inputs = originalInputs({
      prompt: ' 主提示词 ', references: [upload],
      upstreamReferences: [{ id: 'c', text: ' 文字一 ' }, linked, { id: 'd', text: '文字二' }],
      referenceOrder: ['upstream:d', 'uploaded:a', 'upstream:b', 'upstream:c'],
    })
    assert.equal(inputs.prompt, '主提示词\n\n文字二\n\n文字一')
    assert.deepEqual(inputs.references, [upload, linked])
  })

  await t.test('GPT quality and planning stay independent and reference data is redacted from logs', async () => {
    const ids = ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']
    for (const id of ids) {
      const job = settings => prepare({ ...draft, ...settings }, provider + '/v1', id, 'OpenAI')
      const { body } = (await job({ detail: '标准', complexity: '低', references: [ref, ref], outputFormat: 'JPEG' })).spec
      assert.equal(body.quality, 'medium')
      assert.equal(body.complexity, id.startsWith('gpt-image-2.6-') ? 'low' : undefined)
      assert.equal(body.size, '3:4')
      assert.equal(body.resolution, '4k')
      assert.equal(body.images.length, 2)
      assert.equal(body.thinking_level, undefined)
      assert.equal(body.output_format, undefined)
      const { spec } = await job({ prompt: '/拆层 测试', detail: '极致', count: '4' })
      assert.equal(spec.body.quality, id === 'gpt-image-2' ? 'auto' : 'max')
      assert.equal(spec.body.complexity, id.startsWith('gpt-image-2.6-') ? 'high' : undefined)
      assert.equal(spec.body.layer, undefined)
      assert.equal(spec.mode, 'fixed')
      assert.equal(spec.maxBatch, 1)
      await assert.rejects(job({ resolution: '8K' }), /8K/)
      await store.addRequest({ id, startedAt: Date.now() })
      recordParameters(id, body, key, '内置任务服务', false, true)
      await store.updateRequest(id, { status: 'running' })
      const entry = store.getRequestLogs().entries.find(row => row.id === id)
      assert.equal(entry.modelId, body.model)
      assert.doesNotMatch(entry.parameters, /base64|private-|iVBOR/)
    }
  })

  await t.test('Gemini thinking levels and Banana 3-only features stay scoped to their models', async () => {
    for (const [id, level, expected] of [
      ['gemini-3.1-flash-image', '低', 'minimal'], ['gemini-3.1-flash-image-preview', '高', 'high'],
      ['gemini-nano-banana-2.1', '中', 'medium'], ['gemini-3-pro-image', '高', 'high'],
    ]) {
      const { spec } = await prepare({ ...draft, prompt: '拆分图层', outputFormat: 'PNG', thinkingLevel: level }, provider, id)
      assert.equal(spec.body.thinking_level, expected)
      assert.equal(spec.mode, 'variable')
      for (const field of ['quality', 'complexity', 'layer', 'output_format']) assert.equal(spec.body[field], undefined)
      await assert.rejects(prepare({ ...draft, resolution: '8K' }, provider, id), /8K/)
    }
    await assert.rejects(prepare(draft, provider, 'gemini-2.5-flash-image'), /1K/)
    const { spec } = await prepare({ ...draft, resolution: '8K', outputFormat: 'JPEG' })
    assert.equal(spec.body.output_format, 'jpeg')
    assert.equal(spec.body.resolution, '8k')
  })

  await t.test('all supported IDs and canvas aliases submit and poll using the correct model', async t => {
    t.mock.method(timers, 'setTimeout', async () => {})
    const aliases = [
      ['gpt-image-2', 'gpt-image2'], ['gpt-image-2.5-flare', 'gpt-image-2.5'],
      ['gemini-3.1-flash-image', 'nano-banana-2'], ['models/gemini-3.1-flash-image-preview', 'nano-banana-2'],
      ['gemini-3-pro-image', 'nano-banana-pro'], ['google/gemini-3-pro-image-preview', 'nano-banana-pro'],
      ['gemini-nano-banana-2.1', 'nano-banana-2.1'], ['gemini-nano-banana-3', 'nano-banana-3'],
    ]
    reply = (_, init) => init.method === 'POST' ? Response.json({ task_id: 'task_mock', status: 'queued' }, { status: 202 })
      : Response.json({ status: 'completed', data: [{ b64_json: png }] })
    for (const [id, expected] of [...promptHubsModels.map(id => [id, id]), ...aliases]) {
      calls.length = 0
      const protocol = id.includes('gemini') ? 'Gemini' : 'OpenAI'
      const job = await prepare({ ...draft, resolution: '1K', references: [ref] }, provider, id, protocol)
      assert.equal(job.spec.promptHubsAsync, true, id)
      assert.equal(job.spec.hasReferences, true)
      assert.deepEqual(job.spec.references, [])
      const observe = await submit(job)
      const state = await observe()
      assert.equal(state.status, 'completed', id)
      assert.deepEqual(calls.map(c => c.method), ['POST', 'GET'])
      const [post, get] = calls
      assert.equal(post.url, provider + '/v1/images/generations')
      assert.equal(post.headers.prefer, 'respond-async')
      assert.equal(post.headers.authorization, 'Bearer ' + key)
      assert.ok(post.headers['idempotency-key'])
      assert.equal(JSON.parse(post.body).model, expected)
      assert.equal(JSON.parse(post.body).image, 'data:image/png;base64,' + png)
      assert.equal(get.url, provider + '/v1/tasks/task_mock')
    }
    calls.length = 0
  })

  await t.test('multi-image GPT jobs respect single and four-image limits including the last batch', async t => {
    t.mock.method(timers, 'setTimeout', async () => {})
    for (const [id, batches] of [['gpt-image-2.6-flare', [1, 1, 1, 1, 1, 1]], ['gpt-image-2.5-flare-official', [4, 2]]]) {
      calls.length = 0
      const sizes = new Map()
      reply = (url, init) => {
        if (init.method === 'POST') {
          const task_id = 'task_' + sizes.size
          sizes.set(task_id, JSON.parse(init.body).n)
          return Response.json({ task_id, status: 'queued' }, { status: 202 })
        }
        const n = sizes.get(url.split('/').at(-1))
        return Response.json({ status: 'completed', data: Array(n).fill({ b64_json: png }) })
      }
      const job = await prepare({ ...draft, count: '6' }, provider, id, 'OpenAI')
      const observe = await submit(job)
      const state = await observe()
      assert.equal(state.images.length, 6)
      assert.deepEqual([...sizes.values()], batches)
      assert.deepEqual(state.calls.map(call => call.requested), batches)
      const posts = calls.filter(c => c.method === 'POST')
      assert.equal(new Set(posts.map(c => c.headers['idempotency-key'])).size, batches.length)
    }
    calls.length = 0
  })

  await t.test('one submission survives disconnection, repeated local observation and a long wait, then saves all layers', async t => {
    const job = await prepare({ ...draft, prompt: '请拆分图层', references: [ref], thinkingLevel: '中', resolution: '2K' })
    const { spec } = job
    assert.equal(spec.mode, 'layers')
    assert.equal(spec.hasReferences, true)
    assert.deepEqual(spec.references, [])
    assert.equal(spec.body.image, 'data:image/png;base64,' + png)
    assert.equal(spec.body.thinking_level, 'medium')
    assert.equal(spec.body.layer, true)
    await store.addRequest({ id: spec.id, startedAt: Date.now() })
    recordParameters(spec.id, spec.body, key, '内置任务服务', true, true)
    await store.updateRequest(spec.id, { status: 'running' })
    const entry = store.getRequestLogs().entries[0]
    assert.match(entry.protocol, /异步/)
    assert.doesNotMatch(entry.parameters, /base64|private-|iVBOR/)
    let resume, polls = 0, elapsed = 0
    t.mock.method(timers, 'setTimeout', async ms => {
      elapsed += ms
      if (polls === 3) await new Promise(resolve => { resume = resolve })
    })
    reply = (url, init) => {
      if (init.method === 'POST') return Response.json({ task_id: 'task_abc', status: 'queued' }, { status: 202 })
      if (++polls === 1) throw new TypeError('fetch failed')
      if (polls === 2) return new Response('Bad Gateway', { status: 502 })
      if (polls < 100) return Response.json({ status: 'processing', progress: '30%' })
      return Response.json({ status: 'completed', data: [{ b64_json: png }, { url: 'data:image/png;base64,' + png }, { url: 'https://example.test/layer.png' }] })
    }
    const observe = await submit(job)
    const progress = await observe(state => state.calls[0]?.progress)
    assert.equal(runningTaskStatus(progress.calls), '生成中 30%')
    const saved = await readFile(join(dir, spec.id, 'task.json'), 'utf8')
    assert.match(saved, /task_abc/)
    assert.doesNotMatch(saved, /private-|iVBOR|拆分图层/)
    const reattach = await submit(job)
    resume()
    const state = await reattach()
    assert.equal(state.status, 'completed')
    assert.equal(state.images.length, 3)
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].received, 3)
    assert.equal(state.calls[0].reconnecting, undefined)
    assert.equal(elapsed, 400_000)
    assert.equal(calls.length, 101)
    const [post, ...gets] = calls
    assert.equal(post.url, promptHubsEndpoint)
    assert.equal(post.headers.prefer, 'respond-async')
    assert.ok(post.headers['idempotency-key'])
    assert.deepEqual(JSON.parse(post.body), spec.body)
    assert.ok(calls.every(call => call.headers.authorization === 'Bearer ' + key && call.redirect === 'error'))
    assert.ok(gets.every(call => call.url === provider + '/v1/tasks/task_abc' && call.method === 'GET' && !call.body))
    assert.equal((await taskImage(job.endpoint, spec.id, state.images[0], AbortSignal.timeout(2000))).type, 'image/png')
  })

  await t.test('a lost submit response reuses the same key and payload, each new image gets its own key', async t => {
    calls.length = 0
    t.mock.method(timers, 'setTimeout', async () => {})
    reply = () => {
      if (calls.length === 1) throw new TypeError('fetch failed')
      return Response.json({ data: [{ b64_json: png }] })
    }
    const observe = await submit(await prepare({ ...draft, count: '2' }))
    const state = await observe()
    assert.equal(state.images.length, 2)
    assert.equal(calls.length, 3)
    const keys = calls.map(c => c.headers['idempotency-key'])
    assert.equal(keys[0], keys[1])
    assert.equal(calls[0].body, calls[1].body)
    assert.notEqual(keys[1], keys[2])
  })

  await t.test('remote failure is terminal and redacted', async t => {
    calls.length = 0
    t.mock.method(timers, 'setTimeout', async () => {})
    reply = () => calls.length === 1 ? Response.json({ id: 'task_failed', status: 'submitted' }, { status: 202 })
      : Response.json({ status: 'failed', error_code: 'BAD_INPUT', error_message: '格式错误 ' + key })
    const observe = await submit(await prepare())
    const state = await observe()
    assert.equal(state.status, 'failed')
    assert.match(state.issue, /BAD_INPUT.*格式错误/)
    assert.doesNotMatch(JSON.stringify(state), /private-/)
    assert.deepEqual(calls.map(call => call.method), ['POST', 'GET'])
  })
})

test('ambiguous replies and cancellation never launch a replacement task', async t => {
  const spec = { key, body: {} }
  const controller = new AbortController()
  const run = (save = async () => {}) => promptHubsImages(spec, 'key', {}, controller.signal, save)
  let reply
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(reply, { status: 202 }))
  reply = { status: 'queued', id: '../invalid' }
  await assert.rejects(run(), /任务 ID/)
  reply = { status: 'completed', data: [] }
  await assert.rejects(run(), /没有返回图片/)
  reply = { status: 'queued', task_id: 'task_cancel' }
  await assert.rejects(run(async () => controller.abort()), { name: 'AbortError' })
  assert.equal(fetchMock.mock.callCount(), 3)
})
