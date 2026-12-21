import { imageTransport } from './image-download.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as createVite } from 'vite'
import { detectImageMime, identifyImageBlob, safeImageMime } from './image-mime.mjs'

const gif = Buffer.from('47494638396101000100800000ff66000077ee21ff0b4e45545343415045322e30030100000021f90400280000002c000000000100010000020244010021f90400280000002c00000000010001000002024c01003b', 'hex')
const svg = Buffer.from('\uFEFF<?xml version="1.0"?>\n<!-- 画布 -->\n<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="11" fill="#0077ee"/></svg>')
const html = Buffer.from('<html><body><svg /></body></html>')

test('recognizes signatures and an SVG root, not an SVG icon in a web page', () => {
  for (const [header, mime] of [
    ['GIF87a', 'image/gif'], ['RIFF1234WEBP', 'image/webp'], ['BM', 'image/bmp'],
    ['\0\0\0\x18ftypmif1abcdmif1avif', 'image/avif'],
    ['\0\0\0\x14ftypheicabcdmif1avif', 'image/heic'],
    ['\0\0\0\x10ftypmif1abcd', 'image/heif'],
    ['\n<!DOCTYPE svg PUBLIC "svg" "svg.dtd">\n<svg/>', 'image/svg+xml'],
    ['<svg-other/>', undefined], ['<!--<svg>--><html>', undefined], ['', undefined],
  ]) assert.equal(detectImageMime(Buffer.from(header)), mime)
  assert.equal(detectImageMime(Buffer.from(svg.toString(), 'utf16le')), 'image/svg+xml')
  assert.equal(detectImageMime(html), undefined)
})

test('only static SVG survives validation, including files mislabeled as bitmaps', async () => {
  const image = content => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">' + content + '</svg>')
  const local = image('<defs><linearGradient id="color"/></defs><rect fill="url(#color)"/>')
  assert.equal(safeImageMime(local), 'image/svg+xml')
  assert.equal(safeImageMime(svg), 'image/svg+xml')
  for (const data of [
    image('<script/>'), image('<foreignObject/>'), image('<rect onload=""/>'),
    image('<use href="https://example.test/icon"/>'), image('<path fill="url(https://example.test/color)"/>'),
    image('<style/>'), image('<animate/>'), image('<svg xmlns="urn:other"/>'),
    image(' '.repeat(20000) + '<script/>'), Buffer.concat([Buffer.from('<!DOCTYPE svg>'), local]),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'),
  ]) {
    assert.equal(safeImageMime(data), undefined)
    assert.equal(await identifyImageBlob(new Blob([data], { type: 'image/png' })), undefined)
  }
})

test('generated GIF and SVG keep their original bytes and download extensions across channels', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-formats-'))
  process.env.CANVAS_TASK_DIR = dir
  const { imageTasks } = await import('./image-tasks.mjs')
  const server = createServer((req, res) => imageTasks(req, res, () => {
    if (req.method === 'GET') {
      res.setHeader('Content-Type', 'image/png')
      return res.end(req.url === '/gif' ? gif : req.url === '/svg' ? svg : html)
    }
    req.resume()
    if (req.url.endsWith(':generateContent')) {
      return res.end(JSON.stringify({ candidates: [{ content: { parts: [
        { thought: true, inlineData: { data: gif.toString('base64') } },
        { inlineData: { data: svg.toString('base64'), mimeType: 'image/png' } },
        { inlineData: { data: gif.toString('base64') } },
      ] } }] }))
    }
    res.end(JSON.stringify({ data: [
      { b64_json: gif.toString('base64') }, { b64_json: svg.toString('base64') },
      { url: 'data:image/svg+xml;charset=UTF-8;base64,' + svg.toString('base64') },
      { b64_json: 'data:image/png;base64,' + gif.toString('base64') },
      { url: 'data:image/svg+xml,' + encodeURIComponent(svg.toString()) },
      { url: 'https://images.test/gif' }, { url: 'https://images.test/svg' },
      { url: 'data:image/png;base64,' + html.toString('base64') },
      { b64_json: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>').toString('base64') },
    ] }))
  }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  process.env.CANVAS_TRUSTED_MODEL_ORIGINS = origin
  t.after(() => { delete process.env.CANVAS_TRUSTED_MODEL_ORIGINS })
  t.mock.method(imageTransport, 'get', (url, signal) => fetch(origin + url.pathname, { signal }))
  const endpoint = origin + '/api/image-tasks'
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  t.after(async () => {
    server.close()
    await vite.close()
    await rm(dir, { recursive: true, force: true })
    delete globalThis.window
    delete globalThis.document
    delete process.env.CANVAS_TASK_DIR
  })
  const { prepareImageTask, taskHeaders, taskImage } = await vite.ssrLoadModule('/src/imageGeneration.ts')
  const { downloadOriginalImage } = await vite.ssrLoadModule('/src/imageDownload.ts')
  let downloaded
  globalThis.window = { sessionStorage: { getItem: () => 'a'.repeat(48) }, location: { origin }, setTimeout: fn => fn() }
  globalThis.document = {
    createElement: () => ({ click() { downloaded = this.download }, remove() {} }),
    body: { append() {} }, baseURI: origin,
  }
  await t.test('prefer a current proxy, fall back to the updated local service, reject legacy executors', async t => {
    let updated = false
    const proxy = createServer((req, res) => res.end(JSON.stringify({ imageTasks: true, sessionRequired: true, detectsImageFormats: true,
      singleExecutor: true, durableResults: true, publicImageDownloads: updated })))
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
    t.after(() => proxy.close())
    const address = 'http://127.0.0.1:' + proxy.address().port
    const { publishChannelModels, channelModelOptions } = await vite.ssrLoadModule('/src/settings/imageModels.ts')
    const models = [{ id: 'gpt-image-2.6-sunburst', capability: '生图' }]
    const channels = [{ id: 'mock', enabled: true, protocol: 'OpenAI', address: origin, key: 'mock', models }]
    publishChannelModels(channels, { enabled: true, address })
    const [model] = channelModelOptions(channels)
    const draft = { prompt: 'test', count: '1', ratio: '1:1', resolution: '自动', references: [] }
    const prepare = () => prepareImageTask(model, draft, AbortSignal.timeout(2000), 1)
    assert.equal((await prepare()).endpoint, endpoint)
    updated = true
    assert.equal((await prepare()).endpoint, address + '/api/image-tasks')
    updated = false
    window.location.origin = 'https://example.invalid'
    await assert.rejects(prepare(), /新版生图任务服务/)
    window.location.origin = origin
  })
  for (const gemini of [false, true]) {
    const id = crypto.randomUUID()
    const url = origin + (gemini ? '/models/test:generateContent' : '/images/generations')
    const spec = { id, key: 'mock', gemini, url, body: {}, references: [], referenceLimit: 1, mode: 'layers', target: 1, maxBatch: 1 }
    const response = await fetch(endpoint, { method: 'POST', headers: taskHeaders, body: JSON.stringify(spec) })
    assert.equal(response.status, 202)
    const signal = AbortSignal.timeout(5000)
    let state
    do {
      await delay(10)
      state = await (await fetch(endpoint + '/' + id, { headers: taskHeaders, signal })).json()
    } while (state.status === 'running')
    assert.equal(state.status, 'completed')
    const expected = gemini ? [svg, gif] : [gif, svg, svg, gif, svg, gif, svg]
    assert.equal(state.images.length, expected.length)
    for (const item of state.images) {
      const bytes = expected[item.index]
      const mime = bytes === svg ? 'image/svg+xml' : 'image/gif'
      if (!item.url) assert.equal(item.mime, mime)
      const blob = await taskImage(endpoint, id, item, signal)
      assert.equal(blob.type, mime)
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), bytes)
      downloaded = undefined
      await downloadOriginalImage({ blob }, '图片.png', 2)
      assert.equal(downloaded, bytes === svg ? '图片-2.svg' : '图片-2.gif')
    }
  }
  assert.equal(await taskImage(endpoint, '', { url: origin + '/html' }, AbortSignal.timeout(2000)), undefined)
  await downloadOriginalImage({ blob: new Blob([svg], { type: 'image/png' }) }, '历史图片.png')
  assert.equal(downloaded, '历史图片.svg')
})
