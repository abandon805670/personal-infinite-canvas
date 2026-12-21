import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { promptHubsEndpoint, promptHubsModels } from './prompt-hubs-models.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const chromeCandidates = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean)
const chromePath = chromeCandidates.find(candidate => existsSync(candidate))
if (!chromePath) {
  console.error('Chrome/Chromium binary not found. Set CHROME_PATH to run scripts/chrome-e2e.mjs.')
  process.exit(1)
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const png2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4X8HApRDAAKEAH6UD4y0MVgcAAAAASUVORK5CYII=', 'base64')
// Same size, dimensions and PNG signature as png2, but an invalid IHDR color type.
const damagedPng = Buffer.from(png2)
damagedPng[25] = 255

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
    this.ws.addEventListener('message', event => {
      const msg = JSON.parse(event.data)
      if (msg.id) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(msg.error.message))
        else entry.resolve(msg.result)
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params)
      }
    })
  }
  on(method, fn) {
    const list = this.listeners.get(method) ?? []
    list.push(fn)
    this.listeners.set(method, list)
  }
  async send(method, params = {}) {
    await this.ready
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('CDP timeout: ' + method))
      }, 10_000)
      this.pending.set(id, {
        resolve: val => { clearTimeout(timer); resolve(val) },
        reject: err => { clearTimeout(timer); reject(err) },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description || exceptionDetails.text || 'Evaluation failed')
    }
    return result.value
  }
  close() {
    this.ws.close()
  }
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) { lastError = error }
    await delay(100)
  }
  throw new Error('Timed out waiting for: ' + label + (lastError ? ' (' + lastError.message + ')' : ''))
}

async function main() {
  const tempDir = await mkdtemp(join(tmpdir(), 'canvas-chrome-e2e-'))
  const outDir = join(tempDir, 'dist')
  await build({ root: repo, logLevel: 'silent', build: { outDir, emptyOutDir: true } })

  const taskStates = new Map()
  const stats = { gets: new Map(), deletes: new Map(), posts: 0, imageGets: new Map() }

  const mockApi = (req, res, next) => {
    const path = (req.url || '').split('?')[0]
    if (path === '/__seed') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><body>seed</body></html>')
      return
    }
    if (!path.startsWith('/api/image-tasks')) return next()
    const [, , , id, file] = path.split('/')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'POST') {
      const task = taskStates.get(id)
      if (task?.actions && (file === 'recover' || file === 'continue')) {
        task.actions.push(file)
        req.resume()
        res.writeHead(202, { 'Content-Type': 'application/json' })
        res.end('{}')
        return
      }
      stats.posts++
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'unexpected POST in E2E' }))
      return
    }
    if (!id && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ imageTasks: true, sessionRequired: true, detectsImageFormats: true, promptHubsAsync: true, promptHubsModels, taskRecovery: true, durableResults: true, singleExecutor: true, publicImageDownloads: true }))
      return
    }
    if (req.method === 'DELETE' && id && !file) {
      stats.deletes.set(id, (stats.deletes.get(id) ?? 0) + 1)
      taskStates.delete(id)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
      return
    }
    const task = taskStates.get(id)
    if (!task) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{}')
      return
    }
    if (file === undefined) {
      stats.gets.set(id, (stats.gets.get(id) ?? 0) + 1)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(task.state))
      return
    }
    const bytes = task.files[Number(file)]
    if (!bytes) {
      res.writeHead(404).end()
      return
    }
    stats.imageGets.set(id + '-' + file, (stats.imageGets.get(id + '-' + file) ?? 0) + 1)
    res.writeHead(200, { 'Content-Type': 'image/png' })
    if (task.holdDownload) {
      res.write(bytes.subarray(0, 8)) // Leave the body open until the user cancels.
      return
    }
    res.end(bytes)
  }

  const server = await preview({
    root: repo,
    configFile: false,
    build: { outDir },
    plugins: [{
      name: 'mock-image-tasks',
      configurePreviewServer(s) { s.middlewares.use(mockApi) },
    }],
    preview: { port: 0, host: '127.0.0.1' },
  })
  const appOrigin = 'http://127.0.0.1:' + server.httpServer.address().port

  const chrome = spawn(chromePath, [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--remote-debugging-port=0',
    '--user-data-dir=' + join(tempDir, 'profile'),
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let debugPort
  const portReady = new Promise((resolve, reject) => {
    let stderr = ''
    function onStderr(chunk) {
      stderr += chunk.toString()
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr)
      if (match) {
        chrome.stderr.off('data', onStderr)
        debugPort = Number(match[1])
        resolve()
      }
    }
    chrome.stderr.on('data', onStderr)
    chrome.once('exit', code => reject(new Error('Chrome exited early: ' + code + '\n' + stderr.slice(-1000))))
  })

  try {
    await portReady
    const debugBase = 'http://127.0.0.1:' + debugPort

    async function openTab(url = appOrigin + '/') {
      const target = await (await fetch(debugBase + '/json/new?' + encodeURIComponent(url), { method: 'PUT' })).json()
      const client = new CDPClient(target.webSocketDebuggerUrl)
      await client.send('Page.enable')
      await client.send('Runtime.enable')
      const exceptions = []
      client.on('Runtime.exceptionThrown', params => {
        exceptions.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception')
      })
      client.on('Runtime.consoleAPICalled', params => {
        if (params.type === 'error') {
          exceptions.push(params.args.map(a => a.value ?? a.description).join(' '))
        }
      })
      await waitFor(() => client.eval(`location.origin === ${JSON.stringify(appOrigin)} && document.readyState === 'complete'`), 'tab navigation ' + url)
      return { id: target.id, client, exceptions }
    }

    async function openCanvas(url = appOrigin + '/') {
      const tab = await openTab(url)
      await waitFor(() => tab.client.eval(`!!document.querySelector('#canvas, .tile[data-id="c1"] .tile-open')`), 'home or canvas ready')
      const onCanvas = await tab.client.eval(`!!document.querySelector('#canvas')`)
      if (!onCanvas) {
        await tab.client.eval(`document.querySelector('.tile[data-id="c1"] .tile-open').click()`)
        await waitFor(() => tab.client.eval(`!!document.querySelector('#canvas')`), 'canvas opened')
      }
      return tab
    }

    async function closeTab(tab) {
      tab.client.close()
      await fetch(debugBase + '/json/close/' + tab.id)
    }

    // Dispatch through browser hit testing: element.click() silently bypasses covering notices.
    async function clickAction(tab, label) {
      const point = await waitFor(() => tab.client.eval(`(() => {
        const el = [...document.querySelectorAll('.canvas-recovery-actions button')].find(b => b.textContent === ${JSON.stringify(label)});
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const alert = document.querySelector('.workspace-storage-message')?.getBoundingClientRect();
        if (alert && r.left < alert.right && alert.left < r.right && r.top < alert.bottom && alert.top < r.bottom) return false;
        return document.elementFromPoint(x, y) === el && { x, y };
      })()`), 'unobstructed ' + label)
      for (const type of ['mousePressed', 'mouseReleased']) {
        await tab.client.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      }
    }

    async function reloadTab(tab) {
      let resolved = false
      const loaded = new Promise(resolve => {
        tab.client.on('Page.loadEventFired', () => { if (!resolved) { resolved = true; resolve() } })
      })
      await tab.client.send('Page.reload', { ignoreCache: true })
      await loaded
    }

    async function seedWorkspace(tab, record, imageEntries = []) {
      await tab.client.eval(`(async () => {
        await new Promise((resolve, reject) => {
          const del = indexedDB.deleteDatabase('personal-infinite-canvas');
          del.onsuccess = resolve;
          del.onerror = () => reject(del.error);
          del.onblocked = resolve;
        });
        await new Promise((resolve, reject) => {
          const req = indexedDB.open('personal-infinite-canvas', 1);
          req.onupgradeneeded = () => {
            req.result.createObjectStore('workspace');
            req.result.createObjectStore('images', { keyPath: 'id' });
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['workspace', 'images'], 'readwrite');
            tx.objectStore('workspace').put(${JSON.stringify(record)}, 'current');
            const files = tx.objectStore('images');
            for (const entry of ${JSON.stringify(imageEntries)}) {
              const bytes = Uint8Array.from(atob(entry.b64), c => c.charCodeAt(0));
              files.put({ id: entry.id, blob: new Blob([bytes], { type: 'image/png' }) });
            }
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => reject(tx.error);
          };
        });
      })()`)
    }

    async function readDb(tab, decode = false) {
      return tab.client.eval(`(async () => {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open('personal-infinite-canvas', 1);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['workspace', 'images']);
            const wReq = tx.objectStore('workspace').get('current');
            const iReq = tx.objectStore('images').getAll();
            tx.oncomplete = () => {
              db.close();
              Promise.all(iReq.result.map(async ({ id, blob }) => {
                const entry = { id, type: blob?.type, size: blob?.size };
                if (!${decode}) return entry;
                const image = new Image();
                const url = URL.createObjectURL(blob);
                try {
                  image.src = url;
                  await image.decode();
                  return { ...entry, dimensions: [image.naturalWidth, image.naturalHeight] };
                } finally {
                  URL.revokeObjectURL(url);
                }
              })).then(images => resolve({ record: wReq.result, images }), reject);
            };
            tx.onabort = () => reject(tx.error);
          };
        });
      })()`)
    }

    const baseSettings = {
      prompt: 'test prompt', model: 'gpt-image-2.6-flare', modelChannelId: 'ch1', modelName: 'GPT',
      ratio: '1:1', resolution: '1K', detail: '标准', count: '1', references: [], upstreamReferences: [],
    }
    const makeRecord = (imageNodes, imagesMeta = [], extraData = {}, revision = 1, writer = 'seed-writer') => ({
      data: {
        projects: [{ id: 'c1', type: 'canvas', name: 'E2E画布', imageNodes }],
        activeId: 'c1', openIds: ['c1'], folderId: null, filter: 'recent',
        views: { assets: 'grid', projects: 'grid' }, minimapOpen: false,
        showConnections: true, snapToGrid: false, nextId: 10,
        ...extraData,
      },
      revision, writer, savedAt: Date.now(), images: imagesMeta,
    })

    // =========================================================================
    // SCENARIO 1: Missing image shared by card, another card & asset library repairs cleanly,
    // and deleting the original card WITHOUT refreshing keeps the repaired PNG in IndexedDB!
    // =========================================================================
    {
      const taskId = crypto.randomUUID()
      const sharedId = taskId + '-0'
      taskStates.set(taskId, {
        state: { status: 'completed', mode: 'fixed', target: 1, issue: '', images: [{ index: 0, mime: 'image/png' }], calls: [] },
        files: { 0: png },
      })
      const helper = await openTab(appOrigin + '/__seed')
      const record = makeRecord([
        {
          id: 'card-1', x: 0, y: 0,
          pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: baseSettings },
          resultBatches: [{ taskId, order: 1, ratio: '1:1', settings: baseSettings, results: [{ imageId: sharedId }] }],
          activeResultBatch: 1,
        },
        {
          id: 'card-copy', x: 400, y: 0, uploadedSize: { width: 1, height: 1 },
          results: [{ imageId: sharedId }],
        },
      ], [{ id: sharedId, size: png.length }], {
        imageAssets: [{ id: 'image:' + sharedId, type: 'image', source: { imageId: sharedId }, name: '收藏原图', project: 'E2E画布', savedAt: Date.now() }],
      })
      const untouched = { id: 'other', type: 'canvas', name: '未编辑', folder: 'folder', updatedAt: 1234567890000 }
      record.data.projects.push(untouched, { id: 'folder', type: 'folder', name: '归档', updatedAt: untouched.updatedAt })
      await seedWorkspace(helper, record, []) // 0 blobs in images store while metadata still lists sharedId!
      await closeTab(helper)

      const tab = await openCanvas()
      await waitFor(async () => (stats.deletes.get(taskId) ?? 0) === 1, 'Scenario 1 backend DELETE')
      const afterRepair = await readDb(tab)
      assert.equal(afterRepair.images.length, 1)
      assert.equal(afterRepair.images[0].id, sharedId)
      assert.equal(afterRepair.images[0].type, 'image/png')
      assert.equal(afterRepair.images[0].size, png.length)
      assert.equal(stats.imageGets.get(sharedId), 1)
      assert.deepEqual(afterRepair.record.data.projects.slice(1).map(p => p.updatedAt), [untouched.updatedAt, untouched.updatedAt])
      await waitFor(() => tab.client.eval(`!document.querySelector('.workspace-storage-message')`), 'Scenario 1 alert cleared before reload')

      // Delete original card-1 AND card-copy WITHOUT refreshing; Asset Library still references sharedId!
      const revBeforeDelete = afterRepair.record.revision
      await tab.client.eval(`document.querySelector('[data-node-id="card-1"] .canvas-image-placeholder').click()`)
      await waitFor(() => tab.client.eval(`!!document.querySelector('.canvas-card-delete')`), 'Scenario 1 card-1 delete button')
      await tab.client.eval(`document.querySelector('.canvas-card-delete').click()`)
      await waitFor(async () => (await readDb(tab)).record.revision > revBeforeDelete, 'Scenario 1 delete card-1 saved')

      const revBeforeDelete2 = (await readDb(tab)).record.revision
      await tab.client.eval(`document.querySelector('[data-node-id="card-copy"] .canvas-image-placeholder').click()`)
      await waitFor(() => tab.client.eval(`!!document.querySelector('.canvas-card-delete')`), 'Scenario 1 card-copy delete button')
      await tab.client.eval(`document.querySelector('.canvas-card-delete').click()`)
      await waitFor(async () => (await readDb(tab)).record.revision > revBeforeDelete2, 'Scenario 1 delete card-copy saved')

      const afterDeletes = await readDb(tab)
      assert.equal(afterDeletes.images.length, 1, 'Scenario 1: Asset Library PNG MUST NOT be deleted after deleting cards without reload')
      assert.equal(afterDeletes.images[0].id, sharedId)
      assert.equal(afterDeletes.images[0].type, 'image/png')

      // Reload page and confirm PNG persists with zero missing-image alert
      await reloadTab(tab)
      await waitFor(() => tab.client.eval(`!!document.querySelector('#canvas')`), 'Scenario 1 reload render')
      await delay(300)
      const afterReload = await readDb(tab, true)
      assert.equal(afterReload.images.length, 1)
      assert.deepEqual(afterReload.images[0].dimensions, [1, 1])
      assert.equal(afterReload.images[0].type, 'image/png')
      assert.equal(afterReload.images[0].size, png.length)
      const alertText = await tab.client.eval(`document.querySelector('.workspace-storage-message')?.textContent || ''`)
      assert.equal(alertText, '', 'Scenario 1: zero missing-image alert after reload')
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 1 PASS: Missing image repaired across cards & Asset Library; deleting cards without reload keeps PNG')
    }

    // =========================================================================
    // SCENARIO 2: Stale Tab A deletes generating card after Tab B saved -> MUST NOT DELETE backend task
    // =========================================================================
    {
      const taskId = crypto.randomUUID()
      taskStates.set(taskId, {
        state: { status: 'running', mode: 'fixed', target: 1, issue: '', images: [], calls: [] },
        files: {},
      })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([
        { id: 'card-gen', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: baseSettings } },
        { id: 'card-other', x: 400, y: 0, generation: { ...baseSettings, prompt: 'other' } },
      ]), [])
      await closeTab(helper)

      const tabA = await openCanvas()
      await waitFor(() => (stats.gets.get(taskId) ?? 0) >= 1, 'Scenario 2 Tab A polling')
      const tabB = await openCanvas()
      await waitFor(() => tabB.client.eval(`!!document.querySelector('[data-node-id="card-other"]')`), 'Scenario 2 Tab B ready')

      await tabB.client.eval(`document.querySelector('[data-node-id="card-other"] .canvas-image-placeholder').click()`)
      await waitFor(() => tabB.client.eval(`!!document.querySelector('.canvas-card-delete')`), 'Scenario 2 Tab B delete button')
      await tabB.client.eval(`document.querySelector('.canvas-card-delete').click()`)
      await waitFor(async () => (await readDb(tabB)).record.revision >= 3, 'Scenario 2 Tab B saved newer revision')

      await tabA.client.eval(`document.querySelector('[data-node-id="card-gen"] .canvas-image-placeholder').click()`)
      await waitFor(() => tabA.client.eval(`!!document.querySelector('.canvas-card-delete')`), 'Scenario 2 Tab A delete button')
      await tabA.client.eval(`document.querySelector('.canvas-card-delete').click()`)
      await waitFor(() => tabA.client.eval(`(document.querySelector('.workspace-storage-message')?.textContent || '').includes('另一个标签页')`), 'Scenario 2 Tab A conflict message')
      await delay(500)

      assert.equal(stats.deletes.get(taskId) ?? 0, 0, 'Scenario 2: stale Tab A MUST NOT send DELETE to backend')
      const dbAfter = await readDb(tabB)
      assert.equal(dbAfter.record.data.projects[0].imageNodes.find(n => n.id === 'card-gen')?.pendingTask?.id, taskId)
      assert.deepEqual(tabA.exceptions, [])
      assert.deepEqual(tabB.exceptions, [])
      await closeTab(tabA)
      await closeTab(tabB)
      console.log('✅ Scenario 2 PASS: Stale Tab A blocked from deleting backend task on WorkspaceConflict')
    }

    // =========================================================================
    // SCENARIO 3: Tab A saves image 1 & closes -> Tab B takes over, reloads latest state, saves image 2, survives reload
    // =========================================================================
    {
      const taskId = crypto.randomUUID()
      taskStates.set(taskId, {
        state: { status: 'running', mode: 'fixed', target: 2, issue: '', images: [], calls: [] },
        files: { 0: png, 1: png2 },
      })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([
        { id: 'card-takeover', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: { ...baseSettings, count: '2' } } },
      ]), [])
      await closeTab(helper)

      const tA = await openCanvas()
      await waitFor(() => (stats.gets.get(taskId) ?? 0) >= 1, 'Scenario 3 tA owns lock')
      await waitFor(async () => (await readDb(tA)).record.revision >= 2, 'Scenario 3 tA saved rev 2')
      const revBeforeB = (await readDb(tA)).record.revision
      const tB = await openTab()
      await waitFor(() => tB.client.eval(`!!document.querySelector('.tile[data-id="c1"]')`), 'Scenario 3 tB loaded')

      taskStates.get(taskId).state.images = [{ index: 0, mime: 'image/png' }]
      await waitFor(async () => {
        const db = await readDb(tA)
        return db.record.revision > revBeforeB && db.images.some(img => img.id === taskId + '-0')
      }, 'Scenario 3 tA saved image 0')

      await closeTab(tA)
      taskStates.get(taskId).state = {
        status: 'completed', mode: 'fixed', target: 2, issue: '',
        images: [{ index: 0, mime: 'image/png' }, { index: 1, mime: 'image/png' }], calls: [],
      }

      await waitFor(() => (stats.deletes.get(taskId) ?? 0) === 1, 'Scenario 3 tB completed takeover and deleted backend task')
      await reloadTab(tB)
      await waitFor(() => tB.client.eval(`!!document.querySelector('.tile[data-id="c1"], #canvas')`), 'Scenario 3 tB reloaded')
      const finalDb = await readDb(tB, true)
      assert.deepEqual(finalDb.images.map(i => i.id).sort(), [taskId + '-0', taskId + '-1'])
      assert.deepEqual(finalDb.images.map(i => i.dimensions), [[1, 1], [2, 2]])
      assert.equal(stats.imageGets.get(taskId + '-0'), 1, 'Takeover must reuse the valid saved original')
      assert.equal(finalDb.record.data.projects[0].imageNodes[0].pendingTask, undefined)
      assert.equal(finalDb.record.data.projects[0].imageNodes[0].resultBatches[0].results.length, 2)
      assert.equal(stats.posts, 0)
      assert.deepEqual(tB.exceptions, [])
      await closeTab(tB)
      console.log('✅ Scenario 3 PASS: Tab B took over after Tab A closed, kept image 1 + saved image 2, survived reload')
    }

    // =========================================================================
    // SCENARIO 4a & 4b: Click 「结束等待」 -> NO Channel is closed, clean DELETE & conflict guard
    // =========================================================================
    {
      const taskId = crypto.randomUUID()
      taskStates.set(taskId, {
        state: { status: 'paused', mode: 'fixed', target: 2, remaining: 1, issue: '还有 1 张未提交，已暂停。', images: [{ index: 0, mime: 'image/png' }], calls: [] },
        files: { 0: png },
      })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([
        { id: 'card-stop', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', asyncModel: 'gpt-image-2.6-flare', settings: { ...baseSettings, count: '2' } } },
      ]), [])
      await closeTab(helper)

      const tA = await openCanvas()
      await waitFor(async () => (await readDb(tA)).images.some(i => i.id === taskId + '-0'), 'Scenario 4a tA fetched image 0')
      const tB = await openTab()
      await waitFor(() => tB.client.eval(`!!document.querySelector('.tile[data-id="c1"]')`), 'Scenario 4a tB standby ready')
      await delay(300)

      await tA.client.eval(`document.querySelector('[data-node-id="card-stop"] .canvas-image-placeholder').click()`)
      await waitFor(() => tA.client.eval(`Array.from(document.querySelectorAll('button')).some(b => b.textContent === '结束等待')`), 'Scenario 4a stop button')
      const getsBeforeStop = stats.gets.get(taskId) ?? 0
      await tA.client.eval(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '结束等待').click()`)
      await waitFor(() => (stats.deletes.get(taskId) ?? 0) === 1, 'Scenario 4a backend DELETE')
      await delay(400)

      assert.deepEqual(tA.exceptions, [])
      assert.deepEqual(tB.exceptions, [])
      assert.equal(stats.gets.get(taskId) ?? 0, getsBeforeStop, 'Scenario 4a: Tab B must not hijack task')
      await reloadTab(tA)
      await waitFor(() => tA.client.eval(`!!document.querySelector('[data-node-id="card-stop"]')`), 'Scenario 4a tA reloaded')
      const dbFinal = await readDb(tA)
      assert.equal(dbFinal.record.data.projects[0].imageNodes[0].pendingTask, undefined)
      assert.equal(dbFinal.images.length, 1)
      await closeTab(tA)
      await closeTab(tB)
      console.log('✅ Scenario 4a PASS: 「结束等待」 succeeded cleanly (0 exceptions, saved DB, DELETE executed)')
    }
    {
      const taskId = crypto.randomUUID()
      taskStates.set(taskId, {
        state: { status: 'paused', mode: 'fixed', target: 2, remaining: 1, issue: '还有 1 张未提交，已暂停。', images: [{ index: 0, mime: 'image/png' }], calls: [] },
        files: { 0: png },
      })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([
        { id: 'card-stop', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', asyncModel: 'gpt-image-2.6-flare', settings: { ...baseSettings, count: '2' } } },
      ]), [])
      await closeTab(helper)

      const tA = await openCanvas()
      await waitFor(async () => (await readDb(tA)).images.some(i => i.id === taskId + '-0'), 'Scenario 4b tA fetched image 0')
      const tB = await openCanvas()
      await waitFor(() => tB.client.eval(`!!document.querySelector('[data-node-id="card-stop"]')`), 'Scenario 4b tB opened canvas')

      await tA.client.eval(`document.querySelector('[data-node-id="card-stop"] .canvas-image-placeholder').click()`)
      await waitFor(() => tA.client.eval(`Array.from(document.querySelectorAll('button')).some(b => b.textContent === '结束等待')`), 'Scenario 4b stop button')
      await tA.client.eval(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === '结束等待').click()`)
      await delay(500)

      assert.equal(stats.deletes.get(taskId) ?? 0, 0)
      assert.deepEqual(tA.exceptions, [])
      await closeTab(tA)
      await closeTab(tB)
      console.log('✅ Scenario 4b PASS: Conflicted 「结束等待」 skipped backend DELETE with 0 exceptions')
    }

    // =========================================================================
    // SCENARIO 5: Actively renaming a card in Tab B while Tab A finishes task -> MUST NOT lose typed name
    // =========================================================================
    {
      const taskId = crypto.randomUUID()
      taskStates.set(taskId, {
        state: { status: 'running', mode: 'fixed', target: 1, issue: '', images: [], calls: [] },
        files: { 0: png },
      })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([
        { id: 'card-gen', x: 0, y: 0, name: '生成卡', pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: baseSettings } },
        { id: 'card-rename', x: 400, y: 0, name: '旧卡片名', generation: { ...baseSettings, prompt: 'rename' } },
      ]), [])
      await closeTab(helper)

      const tB = await openCanvas()
      const tA = await openCanvas()
      await waitFor(async () => (await readDb(tA)).record.revision >= 3, 'Scenario 5 tA is latest writer')
      // Reload tB: releases lock to tA, and tB reloads directly back onto #canvas in standby without writing DB!
      await reloadTab(tB)
      await waitFor(() => (stats.gets.get(taskId) ?? 0) >= 2, 'Scenario 5 tA took Web Lock and polled')
      await waitFor(() => tB.client.eval(`!!document.querySelector('[data-node-id="card-rename"] .canvas-card-name')`), 'Scenario 5 tB on canvas in standby')

      // Start renaming card-rename in tB (double-click .canvas-card-name -> InlineNameInput opens & focuses)
      await tB.client.eval(`(() => {
        const el = document.querySelector('[data-node-id="card-rename"] .canvas-card-name');
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }));
      })()`)
      await waitFor(() => tB.client.eval(`!!document.querySelector('.canvas-card-name-input')`), 'Scenario 5 InlineNameInput open')
      await tB.client.eval(`(() => {
        const el = document.querySelector('.canvas-card-name-input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, '正在输入的新名称');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      assert.equal(await tB.client.eval(`document.querySelector('.canvas-card-name-input')?.value`), '正在输入的新名称')

      // Now Tab A finishes the task and broadcasts task-finished!
      taskStates.get(taskId).state = {
        status: 'completed', mode: 'fixed', target: 1, issue: '',
        images: [{ index: 0, mime: 'image/png' }], calls: [],
      }
      await waitFor(() => (stats.deletes.get(taskId) ?? 0) === 1, 'Scenario 5 tA finished and broadcasted')
      await delay(500)

      // Tab B MUST NOT have remounted and wiped the active card rename input!
      const stillEditing = await tB.client.eval(`document.querySelector('.canvas-card-name-input')?.value`)
      assert.equal(stillEditing, '正在输入的新名称', 'Scenario 5: in-progress card rename MUST survive other-tab task completion')
      assert.deepEqual(tA.exceptions, [])
      assert.deepEqual(tB.exceptions, [])
      await closeTab(tA)
      await closeTab(tB)
      console.log('✅ Scenario 5 PASS: Active card rename in Tab B survived Tab A completing task')
    }

    // =========================================================================
    // SCENARIO 6: Slow IndexedDB during takeover reload -> user types prompt mid-reload -> MUST NOT be overwritten
    // =========================================================================
    {
      const taskId = crypto.randomUUID()
      taskStates.set(taskId, {
        state: { status: 'running', mode: 'fixed', target: 2, issue: '', images: [], calls: [] },
        files: { 0: png, 1: png2 },
      })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([
        { id: 'card-gen', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: { ...baseSettings, count: '2' } } },
        { id: 'card-prompt', x: 400, y: 0, generation: { ...baseSettings, prompt: 'initial' } },
      ]), [])
      await closeTab(helper)

      const tB = await openCanvas()
      const tA = await openCanvas()
      await waitFor(async () => (await readDb(tA)).record.revision >= 3, 'Scenario 6 tA is latest writer')
      const revBeforeReload = (await readDb(tA)).record.revision
      await reloadTab(tB)
      await waitFor(() => (stats.gets.get(taskId) ?? 0) >= 2, 'Scenario 6 tA holds lock')
      await waitFor(() => tB.client.eval(`!!document.querySelector('[data-node-id="card-prompt"]')`), 'Scenario 6 tB on canvas')

      // Tab A saves image 0 -> IndexedDB revision advances beyond tB's baseRevision
      taskStates.get(taskId).state.images = [{ index: 0, mime: 'image/png' }]
      await waitFor(async () => (await readDb(tA)).record.revision > revBeforeReload, 'Scenario 6 tA saved image 0')

      // Slow down openWorkspace()'s IndexedDB getAll() read in Tab B by 700ms!
      await tB.client.eval(`(() => {
        window.__slowGetAlls = 0;
        const origGetAll = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function(...args) {
          const req = origGetAll.apply(this, args);
          if (this.name === 'images') {
            window.__slowGetAlls++;
            const origDesc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
            let userHandler = null;
            Object.defineProperty(req, 'onsuccess', {
              configurable: true,
              get() { return userHandler; },
              set(fn) {
                userHandler = fn;
                origDesc.set.call(this, function(ev) {
                  setTimeout(() => fn && fn.call(this, ev), 700);
                });
              },
            });
          }
          return req;
        };
      })()`)

      // Close Tab A -> Tab B acquires lock, detects isStale, starts slow openWorkspace() (700ms delay)
      await closeTab(tA)
      await waitFor(() => tB.client.eval(`window.__slowGetAlls >= 1`), 'Scenario 6 slow openWorkspace started')

      // User selects card-prompt and types a new prompt DURING the slow async reload!
      await tB.client.eval(`document.querySelector('[data-node-id="card-prompt"] .canvas-image-placeholder').click()`)
      await waitFor(() => tB.client.eval(`!!document.querySelector('.canvas-image-prompt')`), 'Scenario 6 prompt textarea')
      await tB.client.eval(`(() => {
        const el = document.querySelector('.canvas-image-prompt');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(el, 'MID_RELOAD_TYPED_PROMPT');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)

      // Wait well past the 700ms delayed openWorkspace() completion!
      await delay(1100)
      assert.ok(await tB.client.eval(`window.__slowGetAlls >= 1`), 'Scenario 6: delayed openWorkspace actually ran')
      const promptValue = await tB.client.eval(`document.querySelector('.canvas-image-prompt')?.value`)
      assert.equal(promptValue, 'MID_RELOAD_TYPED_PROMPT', 'Scenario 6: prompt typed mid-reload MUST NOT be overwritten')
      assert.equal(stats.deletes.get(taskId) ?? 0, 0, 'Scenario 6: backend task must not be deleted when reload aborts')
      assert.deepEqual(tB.exceptions, [])
      await closeTab(tB)
      console.log('✅ Scenario 6 PASS: Prompt typed during slow IndexedDB reload survived without being overwritten')
    }

    // Scenario 7: One corrupt blob and one missing blob. The first is also an asset.
    {
      const taskId = crypto.randomUUID()
      const ids = [taskId + '-0', taskId + '-1']
      const settings = { ...baseSettings, count: '2' }
      const state = { status: 'running', mode: 'fixed', target: 2, issue: '', images: [], calls: [] }
      taskStates.set(taskId, { state, files: { 0: png2, 1: png } })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([{
        id: 'repair', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings },
        resultBatches: [{ taskId, order: 1, settings, results: ids.map(imageId => ({ imageId })) }],
      }], [{ id: ids[0], size: png2.length }, { id: ids[1], size: png.length }], {
        imageAssets: [{ id: 'image:' + ids[0], type: 'image', source: { imageId: ids[0] }, name: '收藏原图', project: 'E2E画布', savedAt: 1 }],
      }), [{ id: ids[0], b64: damagedPng.toString('base64') }])
      await assert.rejects(readDb(helper, true), /EncodingError/, 'The corrupted test input must actually fail Chrome decoding')
      await closeTab(helper)
      const tab = await openCanvas()
      const alertText = () => tab.client.eval(`document.querySelector('.workspace-storage-message')?.textContent ?? ''`)
      await waitFor(async () => (await alertText()).includes('共 2 张'), 'Scenario 7 both damaged and missing IDs flagged once')
      state.images.push({ index: 0, mime: 'image/png' })
      await waitFor(async () => (await alertText()).includes('共 1 张'), 'Scenario 7 partial repair updates alert')
      const partial = await readDb(tab, true)
      assert.deepEqual(partial.images[0].dimensions, [2, 2])
      assert.deepEqual(partial.record.data.projects[0].imageNodes[0].resultBatches[0].results.map(r => r.imageId), ids)
      assert.equal(stats.deletes.get(taskId) ?? 0, 0)
      state.images.push({ index: 1, mime: 'image/png' })
      state.status = 'completed'
      await waitFor(() => stats.deletes.get(taskId) === 1, 'Scenario 7 completed and saved')
      await waitFor(async () => !(await alertText()), 'Scenario 7 all repairs clear alert without refreshing')
      assert.deepEqual(ids.map(id => stats.imageGets.get(id)), [1, 1])
      await reloadTab(tab)
      await waitFor(() => tab.client.eval(`!!document.querySelector('#canvas')`), 'Scenario 7 reloaded')
      const saved = await readDb(tab, true)
      assert.deepEqual(saved.images.map(i => i.dimensions), [[2, 2], [1, 1]])
      assert.equal(saved.record.data.projects[0].imageNodes[0].pendingTask, undefined)
      assert.equal(await alertText(), '')
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 7 PASS: Corrupt same-size PNG replaced, missing count 2 → 1 → 0, both originals decode after reload')
    }

    // Scenario 8: A bad server result must not consume the task or lose its good sibling.
    {
      const taskId = crypto.randomUUID()
      const files = { 0: png, 1: damagedPng }
      taskStates.set(taskId, { files, state: { status: 'completed', mode: 'fixed', target: 2, issue: '',
        images: [{ index: 0, mime: 'image/png' }, { index: 1, mime: 'image/png' }], calls: [] } })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([{
        id: 'retry', x: 0, y: 0,
        pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: { ...baseSettings, count: '2' } },
      }]))
      await closeTab(helper)
      const tab = await openCanvas()
      await waitFor(async () => (await readDb(tab)).images.length > 0, 'Scenario 8 good result saved')
      const partial = await readDb(tab, true)
      assert.deepEqual(partial.images.map(img => img.dimensions), [[1, 1]])
      assert.equal(partial.record.data.projects[0].imageNodes[0].pendingTask?.id, taskId)
      await tab.client.eval(`document.querySelector('[data-node-id="retry"] .canvas-image-placeholder').click()`)
      const retryButton = `Array.from(document.querySelectorAll('button')).find(b => b.textContent === '重新取图')`
      await waitFor(() => tab.client.eval(`!!${retryButton}`), 'Scenario 8 paused after three failed reads')
      assert.equal(stats.imageGets.get(taskId + '-1'), 3)
      assert.equal(stats.deletes.get(taskId) ?? 0, 0)
      files[1] = png2
      await clickAction(tab, '重新取图')
      await waitFor(() => stats.deletes.get(taskId) === 1, 'Scenario 8 retried original without resubmitting')
      assert.equal(stats.imageGets.get(taskId + '-0'), 1)
      assert.equal(stats.imageGets.get(taskId + '-1'), 4)
      assert.deepEqual((await readDb(tab, true)).images.map(img => img.dimensions), [[1, 1], [2, 2]])
      assert.equal(stats.posts, 0)
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 8 PASS: Unreadable download kept pending, only bad image re-fetched before cleanup')
    }

    // Scenario 9: A valid replacement is not safe to acknowledge until its write commits.
    {
      const taskId = crypto.randomUUID()
      const imageId = taskId + '-0'
      const state = { status: 'running', mode: 'fixed', target: 1, issue: '', images: [], calls: [] }
      taskStates.set(taskId, { state, files: { 0: png2 } })
      const helper = await openTab(appOrigin + '/__seed')
      await seedWorkspace(helper, makeRecord([{
        id: 'save-failure', x: 0, y: 0, pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings: baseSettings },
        resultBatches: [{ taskId, order: 1, settings: baseSettings, results: [{ imageId }] }],
      }], [{ id: imageId, size: damagedPng.length }]), [{ id: imageId, b64: damagedPng.toString('base64') }])
      await closeTab(helper)
      const tab = await openCanvas()
      await tab.client.eval(`(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(...args) {
          const request = put.apply(this, args);
          if (this.name === 'images') this.transaction.abort();
          return request;
        };
      })()`)
      state.images = [{ index: 0, mime: 'image/png' }]
      state.status = 'completed'
      await waitFor(() => tab.client.eval(`document.querySelector('.workspace-storage-message')?.textContent.includes('自动保存失败')`), 'Scenario 9 save failed')
      assert.equal(stats.deletes.get(taskId) ?? 0, 0)
      assert.equal((await readDb(tab)).record.data.projects[0].imageNodes[0].pendingTask?.id, taskId)
      await reloadTab(tab)
      await waitFor(() => stats.deletes.get(taskId) === 1, 'Scenario 9 successfully retried after reload')
      assert.equal(stats.imageGets.get(imageId), 2)
      assert.deepEqual((await readDb(tab, true)).images[0].dimensions, [2, 2])
      assert.equal(stats.posts, 0)
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 9 PASS: Aborted IndexedDB write kept the backend copy, reload restored and committed it')
    }


    // Test a task in an isolated workspace, with every request answered by mockApi.
    async function seedTask({ status, indices = [], stored = [], missing = [], configure = false, ...options }) {
      const taskId = crypto.randomUUID()
      const settings = { ...baseSettings, count: '2' }
      const state = { status, mode: 'fixed', target: 2, issue: '测试任务', calls: [], remaining: 1,
        plan: { model: settings.model, referenceLimit: 1 }, images: indices.map(index => ({ index, mime: 'image/png' })) }
      const task = { state, files: { 0: png2, 1: png }, ...options }
      taskStates.set(taskId, task)
      const helper = await openTab(appOrigin + '/__seed')
      if (configure) {
        const channel = { id: settings.modelChannelId, name: 'Mock', protocol: 'OpenAI', enabled: true, key: 'fake-test-key',
          address: new URL('/v1', promptHubsEndpoint).href, models: [{ id: settings.model, name: 'Test', capability: '生图' }] }
        await helper.client.eval(`localStorage.setItem('infinite-canvas.channels', JSON.stringify(${JSON.stringify([channel])}))`)
      }
      const ids = [...stored, ...missing].sort((a, b) => a - b).map(index => taskId + '-' + index)
      const card = { id: 'round6', x: 400, y: 220, generation: settings,
        pendingTask: { id: taskId, endpoint: appOrigin + '/api/image-tasks', settings, asyncModel: settings.model } }
      if (ids.length) card.resultBatches = [{ taskId, order: 1, settings, mainIndex: 0, results: ids.map(imageId => ({ imageId })) }]
      await seedWorkspace(helper, makeRecord([card], ids.map(id => ({ id, size: png.length }))),
        stored.map(index => ({ id: taskId + '-' + index, b64: png.toString('base64') })))
      await closeTab(helper)
      return { taskId, task, ids }
    }
    const selectCard = tab => tab.client.eval(`document.querySelector('[data-node-id="round6"] .canvas-image-placeholder').click()`)

    // Scenario 10a–c: While reading a healthy file, cancel only after the local edit commits.
    for (const action of ['delete', 'trash', 'stop']) {
      const { taskId, task } = await seedTask({ status: action === 'stop' ? 'paused' : 'running', holdDownload: true })
      const tab = action === 'trash' ? await openTab() : await openCanvas()
      await waitFor(() => stats.gets.has(taskId), action + ' observing')
      if (action !== 'trash') await selectCard(tab)
      if (action === 'stop') await waitFor(() => tab.client.eval(`!!document.querySelector('.canvas-recovery-actions')`), 'stop visible')
      task.state.images = [{ index: 0, mime: 'image/png' }]
      await waitFor(() => stats.imageGets.has(taskId + '-0'), action + ' during download')
      if (action === 'delete') await tab.client.eval(`document.querySelector('.canvas-card-delete').click()`)
      if (action === 'trash') {
        await tab.client.eval(`document.querySelector('.tile[data-id="c1"] .card-more').click()`)
        await waitFor(() => tab.client.eval(`[...document.querySelectorAll('button')].some(b => b.textContent === '删除画布')`), 'trash menu')
        await tab.client.eval(`[...document.querySelectorAll('button')].find(b => b.textContent === '删除画布').click()`)
        await waitFor(() => tab.client.eval(`!!document.querySelector('dialog[open]')`), 'trash dialog')
        await tab.client.eval(`[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === '移入回收站').click()`)
      }
      if (action === 'stop') await clickAction(tab, '结束等待')
      await waitFor(() => stats.deletes.has(taskId), action + ' cleaned up the task')
      const canvas = (await readDb(tab)).record.data.projects[0]
      assert.equal(canvas.imageNodes[0]?.pendingTask, undefined)
      if (action === 'delete') assert.equal(canvas.imageNodes.length, 0)
      if (action === 'trash') assert.equal(canvas.trashed, true)
      if (action === 'stop') assert.doesNotMatch(canvas.imageNodes[0].generationNotice, /未能读取/)
      assert.equal(stats.deletes.get(taskId), 1)
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 10 PASS: ' + action + ' while downloading sent one DELETE')
    }

    // Scenario 11a/b: A failed file can disappear from the service before the task ends.
    for (const status of ['partial', 'failed']) {
      const { taskId, task } = await seedTask({ status: 'running', indices: [0], missing: [0], files: { 0: damagedPng, 1: png } })
      const tab = await openCanvas()
      await waitFor(() => stats.imageGets.has(taskId + '-0'), 'first download failed')
      task.state.images = status === 'partial' ? [{ index: 1, mime: 'image/png' }] : []
      task.state.status = status
      await waitFor(() => stats.deletes.has(taskId), 'removed slot should not block ' + status)
      const db = await readDb(tab, true)
      assert.equal(db.record.data.projects[0].imageNodes[0].pendingTask, undefined)
      assert.deepEqual(db.images.map(image => image.id), status === 'partial' ? [taskId + '-1'] : [])
      assert.equal(stats.imageGets.get(taskId + '-0'), 1)
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 11 PASS: ' + status + ' finished without retrying an absent slot')
    }

    // Scenario 12a/b: Exhausting reads for one file must not block other remote calls.
    for (const status of ['recovering', 'paused']) {
      const { taskId, task } = await seedTask({ status, indices: [0], configure: true, actions: [], files: { 0: damagedPng, 1: png } })
      const tab = await openCanvas()
      await selectCard(tab)
      await waitFor(() => stats.imageGets.get(taskId + '-0') === 3, status + ' reached read limit')
      await waitFor(() => stats.gets.get(taskId) >= 4, status + ' still polling')
      assert.equal(stats.imageGets.get(taskId + '-0'), 3)
      if (status === 'paused') {
        assert.deepEqual(task.actions, [])
        await clickAction(tab, '继续生成')
      }
      await waitFor(() => task.actions.length === 1, status + ' action')
      assert.deepEqual(task.actions, [status === 'paused' ? 'continue' : 'recover'])
      assert.equal(stats.deletes.get(taskId) ?? 0, 0)
      task.state.status = 'completed'
      await waitFor(() => tab.client.eval(`document.querySelector('.canvas-recovery-actions')?.textContent.includes('重新取图')`), 'file retry after remote completion')
      assert.equal(stats.deletes.get(taskId) ?? 0, 0)
      await tab.client.eval(`document.querySelector('.canvas-card-delete').click()`)
      await waitFor(() => stats.deletes.get(taskId) === 1, 'explicit deletion cleans up unreadable task')
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 12 PASS: ' + status + ' action still available with an unreadable file')
    }

    // Scenario 13: The previously obscured button must work via a real pointer click.
    {
      const { taskId, task, ids } = await seedTask({ status: 'completed', indices: [0, 1], stored: [1], missing: [0],
        files: { 0: damagedPng, 1: png } })
      const tab = await openCanvas()
      await tab.client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
      await selectCard(tab)
      await waitFor(() => tab.client.eval(`document.querySelector('.canvas-recovery-actions')?.textContent.includes('重新取图')`), 'slot 0 retry')
      const checkOrder = async () => {
        const batch = (await readDb(tab)).record.data.projects[0].imageNodes[0].resultBatches[0]
        assert.deepEqual(batch.results.map(r => r.imageId), ids)
        assert.equal(batch.mainIndex, 0)
      }
      await checkOrder()
      assert.ok(await tab.client.eval(`!!document.querySelector('.workspace-storage-message')`))
      task.files[0] = png2
      await clickAction(tab, '重新取图')
      await waitFor(() => stats.deletes.get(taskId) === 1, 'retry via real pointer')
      await checkOrder()
      assert.deepEqual((await readDb(tab, true)).images.map(i => i.dimensions), [[2, 2], [1, 1]])
      assert.equal(stats.imageGets.get(taskId + '-1') ?? 0, 0)
      assert.deepEqual(tab.exceptions, [])
      await closeTab(tab)
      console.log('✅ Scenario 13 PASS: Pointer retry with alert visible kept slot order and main image')
    }
    assert.equal(stats.posts, 0, 'No new generation submissions')
    console.log('\n🎉 ALL 18 REAL-CHROME E2E SCENARIOS PASSED!')
  } finally {
    chrome.kill('SIGTERM')
    await new Promise(resolve => chrome.once('exit', resolve))
    await new Promise(resolve => server.httpServer.close(resolve))
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch(error => {
  console.error('❌ E2E FAILED:', error?.stack || error)
  process.exitCode = 1
})
