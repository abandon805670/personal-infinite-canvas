import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as createVite } from 'vite'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const jpg = '/9j/4AAQSkZJRgABAQAASABIAAD/4QBARXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/+IB7ElDQ19QUk9GSUxFAAEBAAAB3GFwcGwEMAAAbW50clJHQiBYWVogB+oADAAIAAoAKAAzYWNzcEFQUEwAAAAAQVBQTAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1hcHBsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkY3BydAAAARQAAABQd3RwdAAAAWQAAAAUclhZWgAAAXgAAAAUZ1hZWgAAAYwAAAAUYlhZWgAAAaAAAAAUclRSQwAAAbQAAAAoYlRSQwAAAbQAAAAoZ1RSQwAAAbQAAAAobWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCbWx1YwAAAAAAAAABAAAADGVuVVMAAAA0AAAAHABDAG8AcAB5AHIAaQBnAGgAdAAgAEEAcABwAGwAZQAgAEkAbgBjAC4ALAAgADIAMAAyADZYWVogAAAAAAAA9tYAAQAAAADTLVhZWiAAAAAAAABvogAAOPUAAAOQWFlaIAAAAAAAAGKZAAC3hQAAGNpYWVogAAAAAAAAJKAAAA+EAAC2z3BhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAAD/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAB/9oADAMBAAIRAxEAPwD7wooooA//2Q=='

test('Nano Banana 3 sends 8K and downloads the requested image format', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'banana3-test-'))
  process.env.CANVAS_TASK_DIR = dir
  const { imageTasks } = await import('./image-tasks.mjs')
  const calls = []
  const server = createServer((req, res) => imageTasks(req, res, async () => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    calls.push({ path: req.url, method: req.method, body })
    const jpeg = body.generationConfig?.responseFormat?.image.mimeType === 'IMAGE_JPEG' || body.output_format === 'jpeg'
    const data = jpeg ? jpg : png
    res.end(JSON.stringify(body.contents
      ? { candidates: [{ content: { parts: [{ inlineData: { data, mimeType: jpeg ? 'image/jpeg' : 'image/png' } }] } }] }
      : { data: [{ b64_json: data }] }))
  }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = 'http://127.0.0.1:' + server.address().port
  process.env.CANVAS_TRUSTED_MODEL_ORIGINS = address
  t.after(() => { delete process.env.CANVAS_TRUSTED_MODEL_ORIGINS })
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), server: { middlewareMode: true, hmr: false, watch: null } })
  t.after(async () => {
    server.close()
    await vite.close()
    await rm(dir, { recursive: true, force: true })
    delete globalThis.window
  })
  const { prepareImageTask, taskHeaders, taskImage } = await vite.ssrLoadModule('/src/imageGeneration.ts')
  const { publishChannelModels, channelModelOptions } = await vite.ssrLoadModule('/src/settings/imageModels.ts')
  const { downloadOriginalImage } = await vite.ssrLoadModule('/src/imageDownload.ts')
  const { imageGenerationSettings } = await vite.ssrLoadModule('/src/projects.ts')
  globalThis.window = { location: { origin: address }, setTimeout: fn => fn() }
  let downloaded
  globalThis.document = {
    createElement: () => ({ click() { downloaded = this.download }, remove() {} }),
    body: { append() {} },
  }
  t.after(() => { delete globalThis.document })
  for (const protocol of ['Gemini', 'OpenAI']) {
    const models = ['gemini-nano-banana-3', 'gemini-nano-banana-2.1'].map(id => ({ id, capability: '生图' }))
    const channels = [{ id: 'mock', enabled: true, address, protocol, key: 'mock', models }]
    publishChannelModels(channels, { enabled: false })
    const [banana, other] = channelModelOptions(channels)
    const draft = { prompt: 'test', count: '1', resolution: '8K', ratio: '16:9', references: [] }
    const prepare = model => prepareImageTask(model, draft, AbortSignal.timeout(5000), 1)
    await assert.rejects(prepare(other), /8K 仅适用于/)
    const control = await prepareImageTask(other, { ...draft, resolution: '1K', outputFormat: 'JPEG' }, AbortSignal.timeout(5000), 1)
    assert.equal(control.spec.body.generationConfig?.responseFormat, undefined)
    assert.equal(control.spec.body.output_format, undefined)
    for (const outputFormat of ['自动', 'PNG', 'JPEG']) {
      draft.outputFormat = outputFormat
      assert.equal(imageGenerationSettings(draft).outputFormat, outputFormat)
      const { endpoint, spec } = await prepare(banana)
      assert.equal(new URL(spec.url).origin, address)
      const response = await fetch(endpoint, { method: 'POST', headers: { ...taskHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(spec) })
      assert.equal(response.status, 202)
      let state
      for (let i = 0; i < 100; i++) {
        await delay(20)
        state = await (await fetch(endpoint + '/' + spec.id, { headers: taskHeaders })).json()
        if (state.status !== 'running') break
      }
      assert.equal(state.status, 'completed')
      assert.equal(calls.length, 1)
      const { path, method, body } = calls.pop()
      assert.equal(method, 'POST')
      if (protocol === 'Gemini') {
        assert.equal(path, '/v1beta/models/gemini-nano-banana-3:generateContent')
        assert.deepEqual(body.generationConfig.responseFormat, outputFormat === '自动' ? undefined : { image: { mimeType: 'IMAGE_' + outputFormat } })
        assert.deepEqual(body.generationConfig.imageConfig, { aspectRatio: '16:9', imageSize: '8K' })
      } else {
        assert.equal(path, '/v1/images/generations')
        assert.equal(body.model, banana.id)
        assert.equal(body.output_format, outputFormat === '自动' ? undefined : outputFormat.toLowerCase())
        assert.equal(body.size, '7680x4320')
      }
      const blob = await taskImage(endpoint, spec.id, state.images[0], AbortSignal.timeout(2000))
      const jpeg = outputFormat === 'JPEG'
      assert.equal(blob.type, jpeg ? 'image/jpeg' : 'image/png')
      assert.equal(Buffer.from(await blob.arrayBuffer()).toString('base64'), jpeg ? jpg : png)
      downloaded = undefined
      await downloadOriginalImage({ blob }, 'result')
      assert.equal(downloaded, jpeg ? 'result.jpg' : 'result.png')
      t.diagnostic(protocol + ' ' + outputFormat + ' → ' + downloaded)
    }
  }
})
