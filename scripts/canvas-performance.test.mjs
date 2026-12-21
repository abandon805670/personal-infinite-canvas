import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

let dir, vite, canvasWindow, wireInWindow, previewPriority, previewEdge, previewDimensions, canPreview, PreviewCache, requestPreview, prefetchCandidates
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'canvas-performance-'))
  vite = await createServer({ configFile: false, cacheDir: dir, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  ;({ canvasWindow, wireInWindow, previewPriority } = await vite.ssrLoadModule('/src/canvasWindow.ts'))
  ;({ previewEdge, previewDimensions, canPreview, PreviewCache } = await vite.ssrLoadModule('/src/canvasPreview.ts'))
  ;({ requestPreview } = await vite.ssrLoadModule('/src/canvasPreviewQueue.ts'))
  ;({ prefetchCandidates } = await vite.ssrLoadModule('/src/useCanvasPrefetch.ts'))
})
after(async () => {
  await vite?.close()
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('a delivered image supplies its original dimensions without a mounted card or second decode', async t => {
  const { isUsableTaskImage } = await vite.ssrLoadModule('/src/WorkspaceImage.tsx')
  const old = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  let decodes = 0
  class TestImage {
    naturalWidth = 7680
    naturalHeight = 4320
    async decode() {
      if (++decodes === 2) throw new Error('invalid image')
    }
  }
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: TestImage })
  t.after(() => old ? Object.defineProperty(globalThis, 'Image', old) : delete globalThis.Image)
  const sizes = []
  const check = () => isUsableTaskImage(new Blob(['sample'], { type: 'image/jpeg' }), undefined, size => sizes.push(size))
  assert.equal(await check(), true)
  assert.equal(decodes, 1)
  assert.equal(await check(), false)
  assert.deepEqual(sizes, [{ width: 7680, height: 4320 }])
})

test('small pans reuse the same mounted area while large moves, zooms and screen changes refresh it', () => {
  const screen = { width: 1200, height: 800, pixelRatio: 2 }
  const center = { x: -200, y: 100 }
  const first = canvasWindow(center, 2, screen)
  assert.deepEqual(first.inner, { left: -500, right: 100, top: -100, bottom: 300 })
  assert.equal(previewPriority(first, first.inner), 0)
  assert.equal(previewPriority(first, { ...first.inner, left: 140 }), 1)
  assert.equal(previewPriority(first, { ...first.inner, left: 240 }), 2)
  assert.equal(canvasWindow({ x: -180, y: 110 }, 2, screen, first), first)
  assert.notEqual(canvasWindow({ x: -800, y: 110 }, 2, screen, first), first)
  assert.notEqual(canvasWindow(center, 3, screen, first), first)
  assert.notEqual(canvasWindow(center, 2, { ...screen, pixelRatio: 1 }, first), first)
  assert.notEqual(canvasWindow(center, 2, { ...screen, height: 1600 }, first), first)
})

test('continuous pan and zoom never expose the edge of the mounted area', () => {
  const screen = { width: 1440, height: 900, pixelRatio: 1 }
  let area
  for (let i = 0; i <= 400; i++) {
    const center = { x: i * 20 - 5000, y: Math.sin(i / 40) * 320 }
    const scale = .375 + 4.625 * Math.abs(Math.sin(i / 60))
    area = canvasWindow(center, scale, screen, area)
    assert.ok((center.x - area.left) * scale >= screen.width / 2 + 99)
    assert.ok((area.right - center.x) * scale >= screen.width / 2 + 99)
    assert.ok((center.y - area.top) * scale >= screen.height / 2 + 99)
    assert.ok((area.bottom - center.y) * scale >= screen.height / 2 + 99)
  }
})

test('idle prefetch only warms nearby main images, nearest first, within a decode budget', () => {
  const area = canvasWindow({ x: 0, y: 0 }, 1, { width: 1200, height: 800, pixelRatio: 1 })
  const node = (x, side = 1024) => ({ x, y: 0, width: 100, height: 100, results: [{ blob: new Blob([String(x)]) }],
    uploadedSize: { width: side, height: side } })
  const near = node(1000), outer = node(-1460)
  const items = prefetchCandidates([node(5000), outer, node(0), node(1200, 70), near, near,
    { ...node(1250), results: ['https://example.invalid/image'] }], area, .375)
  assert.deepEqual(items.map(item => item.blob), [near.results[0].blob, outer.results[0].blob])
  assert.deepEqual(items.map(item => item.edge), [96, 96])
  const many = Array.from({ length: 400 }, (_, i) => node(1000 + i))
  assert.equal(prefetchCandidates(many, area, .375).length, 320)
  const large = many.map(n => ({ ...n, uploadedSize: { width: 7680, height: 4320 } }))
  assert.equal(prefetchCandidates(large, area, .375).length, 10)
})

test('crossing wires and raised reverse curves survive culling, distant wires do not', () => {
  const view = { left: 0, top: 0, right: 500, bottom: 300 }
  assert.equal(wireInWindow({ x: -2000, y: 150 }, { x: 2000, y: 150 }, view), true)
  assert.equal(wireInWindow({ x: 480, y: 310 }, { x: 20, y: 310 }, view), true)
  assert.equal(wireInWindow({ x: -2000, y: 150 }, { x: -900, y: 120 }, view), false)
})

test('preview tiers oversample the screen, preserve aspect and never upscale a small original', () => {
  const size = { width: 7680, height: 4320 }
  assert.equal(previewEdge(size, 40), 96)
  assert.equal(previewEdge(size, 100), 192)
  assert.equal(previewEdge(size, 200), 384)
  assert.equal(previewEdge(size, 2400), 0)
  assert.equal(previewEdge({ width: 100, height: 80 }, 100), 0)
  assert.deepEqual(previewDimensions(size, 384), { width: 384, height: 216 })
  assert.deepEqual(previewDimensions({ width: 1, height: 12000 }, 192), { width: 1, height: 192 })
})

test('animated or unknown images stay on the original path', async () => {
  const png = name => new Blob([new Uint8Array(12), name], { type: 'image/png' })
  const webp = flag => new Blob([new Uint8Array(12), 'VP8X', new Uint8Array(4), new Uint8Array([flag])], { type: 'image/webp' })
  assert.equal(await canPreview(png('acTL')), false)
  assert.equal(await canPreview(png('IDAT')), true)
  assert.equal(await canPreview(png('iCCP')), false)
  assert.equal(await canPreview(webp(2)), false)
  assert.equal(await canPreview(webp(16)), true)
  assert.equal(await canPreview(new Blob(['gif'], { type: 'image/gif' })), false)
})

test('preview cache respects byte and item limits and favors recent pictures', () => {
  const cache = new PreviewCache(8, 2)
  const a = new Blob(['aa']), b = new Blob(['bbb']), c = new Blob(['c'])
  cache.put('a', a)
  cache.put('b', b)
  assert.equal(cache.get('a'), a)
  cache.put('c', c)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a'), a)
  cache.put('c', new Blob(['1234567']))
  assert.equal(cache.get('a'), undefined)
  cache.put('x', new Blob(['123456789']))
  assert.equal(cache.get('x'), undefined)
  assert.equal(cache.get('c').size, 7)
})

test('preview jobs prioritize visible cards, deduplicate, cancel stale requests and recover from failure', async t => {
  const calls = [], seen = []
  class Worker {
    postMessage(job) { calls.push({ job, reply: data => this.onmessage({ data }) }) }
    terminate() {}
  }
  const env = { window: { setTimeout: (...args) => setTimeout(...args).unref() },
    Worker, OffscreenCanvas: class {}, createImageBitmap() {} }
  for (const [key, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key])
  }
  const source = id => new Blob([id], { type: 'image/jpeg' })
  const near = source('near'), far = source('far'), preview = new Blob(['preview'])
  const size = { width: 1024, height: 1024 }
  const record = image => seen.push(image)
  const cancel = requestPreview(far, size, 192, 2, record)
  requestPreview(near, size, 192, 0, record)
  const unsubscribe = requestPreview(near, size, 192, 0, () => assert.fail('stale client'))
  requestPreview(source('removed'), size, 192, 0, () => assert.fail('removed card'))()
  await Promise.resolve()
  assert.deepEqual(calls.map(c => c.job.blob), [near, far])
  unsubscribe()
  cancel()
  calls[0].reply(preview)
  calls[1].reply(null)
  await Promise.resolve()
  requestPreview(near, size, 192, 0, record)
  requestPreview(near, size, 0, 0, record)
  requestPreview(far, size, 192, 0, record)
  assert.deepEqual(seen, [preview, preview, near, far])
  const large = { width: 7680, height: 4320 }
  requestPreview(source('8K'), large, 384, 0, record)
  requestPreview(source('4K'), { width: 3840, height: 2160 }, 384, 0, record)
  await Promise.resolve()
  assert.equal(calls.length, 3)
  calls[2].reply(preview)
  await Promise.resolve()
  assert.equal(calls.length, 4)
  calls[3].reply(preview)
  await Promise.resolve()
})

test('only unused previews can be compacted, and the cache counts the smaller file without promoting it', () => {
  const cache = new PreviewCache(10, 3)
  const png = new Blob(['123456']), small = new Blob(['12'])
  cache.put('preview', png, true)
  cache.put('small', small)
  assert.equal(cache.release(small), false)
  assert.equal(cache.release(png), true)
  cache.retain(png)
  assert.equal(cache.takeReleased(), undefined)
  cache.release(png)
  assert.equal(cache.takeReleased().blob, png)
  assert.equal(cache.release(png), false)
  cache.replaceIfSmaller('preview', png, new Blob(['too large']))
  cache.replaceIfSmaller('preview', png, new Blob())
  cache.replaceIfSmaller('preview', png, new Blob(['ab']))
  cache.put('new', new Blob(['123456']))
  assert.equal(cache.get('small'), small)
  cache.put('last', new Blob(['x']))
  assert.equal(cache.get('preview'), undefined)
  assert.equal(cache.get('new').size, 6)
})

test('eviction drops queued work and a late compression result cannot overwrite a replacement', () => {
  const cache = new PreviewCache(12, 1)
  const old = new Blob(['first']), next = new Blob(['second'])
  cache.put('a', old, true)
  cache.release(old)
  cache.put('b', next, true)
  assert.equal(cache.hasReleased, false)
  assert.equal(cache.release(old), false)
  cache.release(next)
  const job = cache.takeReleased()
  cache.put('b', old)
  cache.replaceIfSmaller(job.key, job.blob, new Blob(['x']))
  assert.equal(cache.get('b'), old)
})

test('a shared preview is released only when its final image URL reference is gone', async () => {
  const { acquireLocalImageUrl, releaseLocalImageUrl } = await vite.ssrLoadModule('/src/WorkspaceImage.tsx')
  const shared = new Blob(['preview']), released = []
  const first = acquireLocalImageUrl(shared)
  assert.equal(acquireLocalImageUrl(shared), first)
  releaseLocalImageUrl(shared, blob => released.push(blob))
  assert.equal(released.length, 0)
  releaseLocalImageUrl(shared, blob => released.push(blob))
  assert.deepEqual(released, [shared])
})

test('the worker rejects transparency, lossy encoding and unsupported formats before replacing PNG', async t => {
  const png = new Blob(['original'], { type: 'image/png' })
  const webp = new Blob(['small'], { type: 'image/webp' })
  let alpha = 255, red = 60, output = webp, encodes = 0, closed = 0
  const replies = []
  class TestCanvas {
    constructor(width, height) { this.width = width; this.height = height }
    getContext() {
      let data
      return { canvas: this, clearRect() {}, drawImage(bitmap) { data = bitmap.data }, getImageData() { return { data } } }
    }
    async convertToBlob() { encodes++; return output }
  }
  const env = { self: { postMessage: blob => replies.push(blob) }, OffscreenCanvas: TestCanvas,
    createImageBitmap: async blob => ({ width: 1, height: 1, close() { closed++ },
      data: Uint8ClampedArray.of(blob === png ? 60 : red, 10, 20, alpha) }) }
  for (const [key, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key])
  }
  await vite.ssrLoadModule('/src/canvasPreview.worker.ts')
  const compact = () => env.self.onmessage({ data: { blob: png, compact: true } })
  await compact()
  alpha = 254
  await compact()
  assert.equal(encodes, 1)
  alpha = 255
  red = 59
  await compact()
  output = new Blob(['png'], { type: 'image/png' })
  await compact()
  assert.deepEqual(replies, [webp, null, null, null])
  assert.equal(closed, 6)
})

test('zoom keeps labels and ports at screen size, releases detached cards and defers to editors', async () => {
  const { CanvasNodeZoom } = await vite.ssrLoadModule('/src/canvasNodeZoom.ts')
  const element = () => ({ style: {} })
  const label = element(), image = element(), edge = element(), port = element()
  const children = { '.canvas-image-label': label, '.canvas-image-placeholder > .canvas-image-result': image,
    '.canvas-image-edge': edge }
  const card = { querySelector: name => children[name], querySelectorAll: () => [port],
    style: { setProperty(key, value) { this[key] = value }, removeProperty(key) { delete this[key] } } }
  const zoom = new CanvasNodeZoom(.5)
  const detach = zoom.attach(card, 100, false)
  assert.equal(label.style.maxWidth, '100px')
  assert.equal(image.style.width, 'calc(100% + 4px)')
  assert.equal(edge.style.boxShadow, 'inset 0 0 0 2px currentColor')
  zoom.update(2)
  assert.equal(port.style.scale, '0.5')
  assert.equal(label.style.maxWidth, '200px')
  assert.equal(image.style.height, 'calc(100% + 1px)')
  detach()
  zoom.update(1)
  assert.equal(port.style.scale, '0.5')
  const unselect = zoom.attach(card, 160, true)
  assert.equal(label.style.maxWidth, '160px')
  assert.equal(image.style.width, '')
  assert.equal(image.style.height, '')
  assert.equal(card.style['--canvas-ui-scale'], '1')
  unselect()
  zoom.attach(card, 160, false)()
  assert.equal(card.style['--canvas-ui-scale'], undefined)
})
