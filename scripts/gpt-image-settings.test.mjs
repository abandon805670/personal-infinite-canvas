import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as createVite } from 'vite'

const quality = { 自动: 'auto', 低: 'low', 标准: 'medium', 高: 'high', 超高: 'xhigh', 极致: 'max' }
const complexity = { 低: 'low', 中: 'medium', 高: 'high' }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('GPT quality and complexity remain independent on generation and edit requests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gpt-settings-'))
  process.env.CANVAS_TASK_DIR = dir
  const { imageTasks } = await import('./image-tasks.mjs')
  const calls = []
  const server = createServer((req, res) => imageTasks(req, res, async () => {
    const input = new Response(req, { headers: req.headers })
    const body = req.url.endsWith('/edits') ? Object.fromEntries(await input.formData()) : await input.json()
    calls.push({ path: req.url, body })
    res.end(JSON.stringify({ data: [{ b64_json: png }] }))
  }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = 'http://127.0.0.1:' + server.address().port
  process.env.CANVAS_TRUSTED_MODEL_ORIGINS = address
  t.after(() => { delete process.env.CANVAS_TRUSTED_MODEL_ORIGINS })
  const vite = await createVite({ configFile: false, cacheDir: join(dir, 'vite'), server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
  t.after(async () => {
    server.close()
    await vite.close()
    delete globalThis.window
    delete process.env.CANVAS_TASK_DIR
    await rm(dir, { recursive: true, force: true })
  })
  const { prepareImageTask, taskHeaders } = await vite.ssrLoadModule('/src/imageGeneration.ts')
  const { publishChannelModels, channelModelOptions, imageQualityOptions, supportsImageComplexity } =
    await vite.ssrLoadModule('/src/settings/imageModels.ts')
  const { imageGenerationSettings, migrateImageSettings, updateCanvasImageNode } = await vite.ssrLoadModule('/src/projects.ts')
  const { canvasGraph, restoreCanvasGraph, repositionCanvasNodes } = await vite.ssrLoadModule('/src/canvasHistory.ts')
  const { defaultPreferences, imageDraftDefaults, newImageCardSettings } = await vite.ssrLoadModule('/src/settings/preferencesData.ts')
  globalThis.window = { location: { origin: address } }
  const ids = ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']
  const models = [...ids, 'gpt-image-2.6'].map(id => ({ id, capability: '生图' }))
  const channels = [{ id: 'mock', enabled: true, address, protocol: 'OpenAI', key: 'mock', models }]
  publishChannelModels(channels, { enabled: false })
  const options = channelModelOptions(channels)
  await t.test('first GPT card defaults to auto and older canvases retain the last quality', () => {
    const preferences = defaultPreferences()
    const fallback = imageDraftDefaults(preferences)
    assert.equal(newImageCardSettings(fallback, options).detail, '自动')
    for (const model of options) {
      const defaults = imageDraftDefaults(preferences, model)
      const gpt = ids.includes(model.id)
      assert.equal(defaults.detail, gpt ? '自动' : '低')
      assert.equal(defaults.ratio, '1:1')
      assert.equal(defaults.count, '1')
      for (const detail of imageQualityOptions(model)) {
        const generation = { ...defaults, detail, ratio: '16:9', count: '6', complexity: '中', prompt: 'previous' }
        const project = {
          lastImageCard: { id: 'last', settings: imageGenerationSettings(defaults) },
          imageNodes: [{ id: 'last', generation }],
        }
        const next = newImageCardSettings(migrateImageSettings({ ...project, type: 'canvas' }).lastImageSettings, options)
        assert.deepEqual(next, imageGenerationSettings(generation))
        assert.equal(next.detail, detail)
      }
    }
  })
  await t.test('deleting B keeps its settings until A is edited, including across reloads and undo', () => {
    const a = { ...imageDraftDefaults(defaultPreferences(), options[4]), ratio: '16:9', detail: '高', resolution: '2K', count: '6' }
    const empty = { type: 'canvas', id: 'one', imageNodes: [{ id: 'A', generation: a }] }
    const edit = (project, id, patch, change) => updateCanvasImageNode(project, id,
      node => ({ ...node, generation: { ...node.generation, ...patch } }), change)
    const inherit = project => newImageCardSettings(project.lastImageSettings, options)
    const initial = migrateImageSettings(empty)
    const another = migrateImageSettings({ ...empty, id: 'two' })
    const b = { ...inherit(initial), prompt: 'B', references: [] }
    const both = { ...initial, imageNodes: [...initial.imageNodes, { id: 'B', generation: b }] }
    const changed = edit(both, 'B', { resolution: '4K', detail: '极致', complexity: '低' }, 'settings')
    const deleted = { ...changed, imageNodes: [changed.imageNodes[0]] }
    const moved = repositionCanvasNodes(deleted, new Map([['A', { x: 300, y: 50 }]]))
    const prompted = edit(moved, 'A', { prompt: 'A', references: [{ id: 'ref' }] })
    assert.deepEqual(inherit(prompted), { ...imageGenerationSettings(a), resolution: '4K', detail: '极致', complexity: '低' })
    const edited = edit(prompted, 'A', { resolution: '1K', detail: '标准', complexity: '中' }, 'settings')
    const refreshed = migrateImageSettings(structuredClone(edited))
    const expected = { ...imageGenerationSettings(a), resolution: '1K', detail: '标准', complexity: '中' }
    assert.deepEqual(inherit(refreshed), expected)
    assert.deepEqual(inherit(restoreCanvasGraph(refreshed, canvasGraph(both))), expected)
    assert.deepEqual(inherit(another), imageGenerationSettings(a))
    assert.deepEqual(inherit(migrateImageSettings({ ...empty, lastImageCard: { id: 'B', settings: changed.lastImageSettings } })), inherit(changed))
  })
  await t.test('editing an older card or recalled batch takes precedence, viewing the batch alone does not', () => {
    const defaults = imageDraftDefaults(defaultPreferences(), options[1])
    const initial = { type: 'canvas', imageNodes: ['A', 'B'].map(id => ({ id, generation: defaults })) }
    const edited = updateCanvasImageNode(initial, 'A', node => ({
      ...node, generation: { ...defaults, model: 'gemini-nano-banana-3', modelChannelId: 'google', resolution: '8K',
        outputFormat: 'JPEG', thinkingLevel: '高' },
    }), 'settings')
    assert.deepEqual(edited.lastImageSettings, imageGenerationSettings(edited.imageNodes[0].generation))
    const recalled = updateCanvasImageNode(edited, 'B', node => ({
      ...node, batchDraft: { settings: { ...defaults, prompt: 'old', upstreamReferences: [] } },
    }))
    assert.equal(recalled.lastImageSettings, edited.lastImageSettings)
    const adjusted = updateCanvasImageNode(recalled, 'B', node => ({
      ...node, batchDraft: { settings: { ...node.batchDraft.settings, count: '8' } },
    }), 'settings')
    assert.deepEqual(adjusted.lastImageSettings, { ...imageGenerationSettings(defaults), count: '8' })
  })
  const prepare = (model, detail, complexity, references = []) => prepareImageTask(model, {
    prompt: 'test', count: '1', resolution: '1K', ratio: '1:1', references, detail, complexity,
  }, AbortSignal.timeout(5000), 1)

  async function send({ endpoint, spec }) {
    assert.equal(new URL(spec.url).origin, address)
    const response = await fetch(endpoint, { method: 'POST', headers: { ...taskHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(spec) })
    assert.equal(response.status, 202)
    let state
    for (let i = 0; i < 100; i++) {
      await delay(10)
      state = await (await fetch(endpoint + '/' + spec.id, { headers: taskHeaders })).json()
      if (state.status !== 'running') break
    }
    assert.equal(state.status, 'completed')
    assert.equal(calls.length, 1)
    return calls.pop()
  }

  for (const model of options.slice(0, ids.length)) {
    await t.test(model.id, async () => {
      const planning = model.id.startsWith('gpt-image-2.6-')
      const levels = Object.keys(quality).slice(0, model.id === 'gpt-image-2' ? 4 : 6)
      assert.deepEqual(imageQualityOptions(model), levels)
      assert.equal(supportsImageComplexity(model), planning)
      for (const detail of levels) {
        for (const level of planning ? Object.keys(complexity) : ['低']) {
          const { path, body } = await send(await prepare(model, detail, level))
          assert.equal(path, '/v1/images/generations')
          assert.equal(body.model, model.id)
          assert.equal(body.quality, quality[detail])
          assert.equal(body.complexity, planning ? complexity[level] : undefined)
        }
      }
      const { path, body } = await send(await prepare(model, '低', undefined, [{ name: 'example.png', source: 'data:image/png;base64,' + png }]))
      assert.equal(path, '/v1/images/edits')
      assert.equal(body.image.type, 'image/png')
      assert.equal(body.quality, 'low')
      assert.equal(body.complexity, planning ? 'high' : undefined)
      assert.equal((await prepare(model, '中')).spec.body.quality, 'medium')
    })
  }
  assert.equal(imageGenerationSettings({ detail: '极致', complexity: '中' }).complexity, '中')
  assert.equal((await prepare(options[0], '极致')).spec.body.quality, 'auto')
  const other = options.at(-1)
  assert.deepEqual(imageQualityOptions(other), ['低', '中', '高'])
  assert.equal((await prepare(other, '标准', '高')).spec.body.complexity, undefined)
})
