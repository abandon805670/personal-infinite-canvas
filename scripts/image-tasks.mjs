import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { modelDestination, modelFetch } from './model-request.mjs'
import { publicImageResponse } from './image-download.mjs'
import { canvasOrigin, localHost } from './canvas-origin.mjs'
import { safeImageMime } from './image-mime.mjs'
import { channelError, logText, networkCode } from './request-diagnostics.mjs'
import { promptHubsEndpoint, promptHubsImages, recoverablePoll, recoveryExhausted } from './prompt-hubs.mjs'
import { promptHubsBatchLimit, promptHubsModels } from './prompt-hubs-models.mjs'
import { atomicWrite, createTaskStore, retention, taskIdPattern } from './task-store.mjs'

const store = createTaskStore()
const active = new Map()
const operations = new Map()
const idPattern = taskIdPattern
const pendingImages = state => state.images.filter(image => image.url && !image.mime)
const maxCacheAttempts = 20
const maxCacheWindow = 60 * 60_000
const maxTextImageCalls = 10
const permanentDownloadStatuses = new Set([400, 404, 410, 451])

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

function permanentError(message) {
  const error = new Error(message)
  error.permanent = true
  return error
}

function keyFingerprint(taskId, key) {
  return createHash('sha256').update(taskId + '\0' + key).digest('hex').slice(0, 16)
}

function withTask(id, action) {
  const previous = operations.get(id) || Promise.resolve()
  const operation = previous.then(action)
  const settled = operation.catch(() => {}).finally(() => {
    if (operations.get(id) === settled) operations.delete(id)
  })
  operations.set(id, settled)
  return operation
}

function journal(dir, state) {
  let writing = Promise.resolve()
  return () => {
    state.updatedAt = Date.now()
    const snapshot = JSON.stringify(state)
    const next = writing.catch(() => {}).then(async () => {
      await atomicWrite(join(dir, 'task.json'), snapshot)
      const job = active.get(basename(dir))
      if (job?.state === state) job.published = JSON.parse(snapshot)
    })
    writing = next
    return next
  }
}

async function downloadImage(url, signal) {
  const response = await publicImageResponse(url, AbortSignal.any([signal, AbortSignal.timeout(20_000)]))
  const limit = 64 * 1024 * 1024
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw permanentError('图片文件超过缓存大小上限')
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    if (permanentDownloadStatuses.has(response.status)) {
      throw permanentError('图片下载链接已失效（HTTP ' + response.status + '）')
    }
    throw new Error('图片暂时无法下载')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw permanentError('图片文件超过缓存大小上限')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  const mime = safeImageMime(bytes)
  if (!mime) throw permanentError('下载内容不是有效图片')
  return { bytes, mime }
}

async function cacheImages(dir, state, signal, save, items = pendingImages(state)) {
  for (const item of items) {
    signal.throwIfAborted()
    try {
      const { bytes, mime } = await downloadImage(item.url, signal)
      await atomicWrite(join(dir, String(item.index)), bytes)
      // Never publish a local image until the complete file has been committed.
      item.mime = mime
      delete item.url
      delete item.cacheError
      delete item.cacheAttempts
      delete item.cacheFirstFailedAt
      await save()
    } catch (error) {
      signal.throwIfAborted()
      item.cacheAttempts = (item.cacheAttempts ?? 0) + 1
      item.cacheFirstFailedAt ||= Date.now()
      const exhausted = Boolean(error?.permanent) || item.cacheAttempts >= maxCacheAttempts ||
        Date.now() - item.cacheFirstFailedAt >= maxCacheWindow
      if (exhausted) {
        state.images = state.images.filter(image => image !== item)
        const reason = error?.permanent ? error.message : '图片多次保存失败，下载链接可能已失效。'
        state.cacheFailed = true
        state.cacheFailureIssue ||= reason
        await save()
      } else {
        item.cacheError = '图片已生成，暂时无法保存到本机，将自动重试。'
      }
    }
  }
  if (pendingImages(state).length) {
    if (items.length) state.cacheRetryAt = Date.now() + 30_000
    if (['completed', 'partial', 'failed'].includes(state.status)) {
      state.resultStatus = state.status
      state.resultIssue = state.issue
      state.status = 'saving'
      state.issue = '图片已生成，正在等待保存到本机。'
      delete state.finishedAt
    }
  } else {
    delete state.cacheRetryAt
    if (state.status === 'saving') {
      state.status = state.resultStatus || 'completed'
      state.issue = state.resultIssue || ''
      delete state.resultStatus
      delete state.resultIssue
    }
    if (state.cacheFailed && ['completed', 'partial', 'failed'].includes(state.status)) {
      state.status = state.images.some(image => image.mime) ? 'partial' : 'failed'
      state.issue = state.issue || state.cacheFailureIssue || '图片保存失败。'
      delete state.cacheFailed
      delete state.cacheFailureIssue
    }
  }
}

function finishTimestamp(state) {
  if (['completed', 'partial', 'failed'].includes(state.status)) state.finishedAt ||= Date.now()
}

async function repairCachedImages(dir, state) {
  // A crash can happen after the image rename but before its journal update.
  // Adopt those complete local files before trying an expiring URL again.
  for (const name of await readdir(dir)) {
    if (!/^\d+$/.test(name) || !Number.isSafeInteger(Number(name))) continue
    const index = Number(name)
    const item = state.images.find(image => image.index === index)
    if (item?.mime) continue
    const bytes = await readFile(join(dir, name))
    const mime = safeImageMime(bytes)
    if (!mime) continue
    state.images = state.images.filter(image => image.index !== index)
    state.images.push({ index, mime })
  }
  state.images.sort((a, b) => a.index - b.index)
}

function applyStatus(state, next) {
  Object.assign(state, next)
  if (!next.remaining) delete state.remaining
}

function restartedState(state) {
  if (state.plan) expireStaleCalls(state)
  if (state.status === 'running') {
    const receivedAll = !state.calls.some(call => call.error) && (state.mode === 'layers'
      ? state.calls.length > 0 && state.calls.every(call => call.saved)
      : Number.isInteger(state.target) && state.images.length >= state.target)
    applyStatus(state, state.plan ? checkpointStatus(state) : receivedAll ? { status: 'completed', issue: '' }
      : { status: state.images.length ? 'partial' : 'failed',
        issue: '任务服务已重启，已收到的图片仍保留；未返回的请求结果未知，请先核对渠道记录。' })
  } else if (['recovering', 'paused'].includes(state.status) && state.plan) {
    applyStatus(state, checkpointStatus(state))
  }
  if (pendingImages(state).length && ['completed', 'partial', 'failed'].includes(state.status)) {
    state.resultStatus = state.status
    state.resultIssue = state.issue
    state.status = 'saving'
    state.issue = '图片已生成，正在等待保存到本机。'
    delete state.finishedAt
  }
  if (state.status === 'saving' && !pendingImages(state).length) {
    state.status = state.resultStatus || 'completed'
    state.issue = state.resultIssue || ''
    delete state.resultStatus
    delete state.resultIssue
    delete state.cacheRetryAt
  }
  if ((state.cacheFailed || (state.plan && state.mode !== 'layers' && state.status === 'completed' && state.images.length < state.plan.target)) &&
      !pendingImages(state).length && ['completed', 'partial', 'failed'].includes(state.status)) {
    state.status = state.images.some(image => image.mime) ? 'partial' : 'failed'
    state.issue = state.issue || state.cacheFailureIssue || '图片保存失败。'
    delete state.cacheFailed
    delete state.cacheFailureIssue
  }
  return state
}

function launchCache(id, dir, state) {
  if (active.has(id) || !pendingImages(state).length || state.cacheRetryAt > Date.now()) return
  const controller = new AbortController()
  const save = journal(dir, state)
  const job = { kind: 'cache', controller, state, dir, published: structuredClone(state), done: undefined }
  active.set(id, job)
  job.done = (async () => {
    try {
      await cacheImages(dir, state, controller.signal, save)
      finishTimestamp(state)
      await save()
    } catch {
      // Cache jobs exit on abort ('yield' or DELETE) without failing the background loop.
    } finally {
      try {
        if (controller.signal.aborted && controller.signal.reason !== 'yield') {
          await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
      } finally { active.delete(id) }
    }
  })().catch(() => {})
}

let maintenance
export function maintainImageTasks(restart = false) {
  return maintenance ??= (async () => {
    for (const { id, dir, state: entry } of await store.entries()) {
      if (entry.status === 'unreadable') continue
      await withTask(id, async () => {
        if (active.has(id)) return
        let state
        try { state = JSON.parse(await readFile(join(dir, 'task.json'), 'utf8')) }
        catch (error) { if (error.code === 'ENOENT') return; throw error }
        const before = JSON.stringify(state)
        await repairCachedImages(dir, state)
        restartedState(state)
        if (restart && pendingImages(state).length) delete state.cacheRetryAt
        finishTimestamp(state)
        if (before !== JSON.stringify(state)) await journal(dir, state)()
        if (active.size < 2) launchCache(id, dir, state)
      })
    }
    return store.cleanup(active, retention, Date.now(), withTask)
  })().finally(() => { maintenance = undefined })
}

export async function initializeImageTasks() {
  await store.initialize()
  await maintainImageTasks(true)
}

function decodeImage(data) {
  if (typeof data !== 'string') return
  if (/^data:/i.test(data)) {
    const comma = data.indexOf(',')
    if (comma < 0) return
    const encoded = data.slice(comma + 1)
    if (!/;base64$/i.test(data.slice(0, comma))) {
      // Some channels embed a URL-encoded SVG rather than base64.
      try { return Buffer.from(decodeURIComponent(encoded)) } catch { return }
    }
    data = encoded
  }
  if (/^[A-Za-z0-9+/\s]+={0,2}$/.test(data.trim())) return Buffer.from(data, 'base64')
}

// Share upstream call capacity across tasks, including calls queued by different cards.
function createSlotLimiter() {
  let activeCalls = 0
  const waiters = new Set()
  return async function withSlot(limit, signal, run) {
    while (activeCalls >= limit) {
      signal.throwIfAborted()
      await new Promise(resolve => {
        function ready() {
          waiters.delete(ready)
          signal.removeEventListener('abort', ready)
          resolve()
        }
        waiters.add(ready)
        signal.addEventListener('abort', ready, { once: true })
      })
    }
    signal.throwIfAborted()
    activeCalls++
    try { return await run() } finally {
      activeCalls--
      for (const ready of [...waiters]) ready()
    }
  }
}
const withReferenceSlot = createSlotLimiter()
const withTextImageSlot = createSlotLimiter()

async function upstream(spec, count, signal, call) {
  const headers = new Headers({ accept: 'application/json' })
  headers.set(spec.gemini ? 'x-goog-api-key' : 'authorization', spec.gemini ? spec.key : 'Bearer ' + spec.key)
  let body
  if (!spec.gemini && spec.references.length) {
    body = new FormData()
    for (const [key, value] of Object.entries({ ...spec.body, n: count })) body.set(key, String(value))
    for (const ref of spec.references) {
      body.append(spec.references.length === 1 ? 'image' : 'image[]',
        new Blob([Buffer.from(ref.data, 'base64')], { type: ref.mimeType }), ref.name)
    }
  } else {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(spec.gemini ? spec.body : { ...spec.body, n: count })
  }
  const response = await modelFetch(spec.url, { method: 'POST', headers, body, redirect: 'error', signal })
  call.http = response.status
  if (!response.ok) {
    call.error = channelError(await response.json().catch(() => null), spec.key)
    throw new Error('渠道请求失败（HTTP ' + response.status + '）')
  }
  return response.json().catch(error => {
    if (error instanceof SyntaxError) throw new Error('渠道未返回有效的 JSON')
    throw error
  })
}

function readImages(json, spec, call) {
  if (json?.error) {
    call.error = channelError(json, spec.key)
    throw new Error('渠道返回错误')
  }
  const candidates = json.candidates ?? []
  const blocked = Boolean(json.promptFeedback?.blockReason) || candidates.some(c =>
    ['SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT'].includes(c.finishReason))
  const parts = spec.gemini
    ? candidates.flatMap(c => (c.content?.parts ?? []).filter(p => !p.thought).map(p => p.inlineData ?? p.inline_data))
    : (json.data ?? []).map(p => ({ data: p?.b64_json, url: p?.url }))
  const images = []
  for (const part of parts) {
    // A valid inline original takes precedence over a short-lived download URL.
    const bytes = decodeImage(/^data:/i.test(part?.url) ? part.url : part?.data)
    const mime = bytes && safeImageMime(bytes)
    if (mime) images.push({ bytes, mime })
    else if (typeof part?.url === 'string' && /^https?:\/\//i.test(part.url)) images.push({ url: part.url })
  }
  call.received = images.length
  if (blocked) call.error = '渠道审核拦截'
  else if (!images.length) call.error = channelError(json, spec.key) || '渠道未返回可用图片'
  return { images, blocked }
}

// A plan is fixed before sending known-size calls. Only variable-size calls depend on earlier results.
export async function scheduleImages({ target, mode, maxBatch }, request, accept, signal) {
  let received = 0
  let issue = ''
  async function attempt(size, limit, slot) {
    signal.throwIfAborted()
    let response
    try { response = await request(size, slot) }
    catch (error) {
      signal.throwIfAborted()
      issue ||= error.name === 'TimeoutError' ? '渠道响应超时' : error.message
      return false
    }
    signal.throwIfAborted()
    const images = response.images.slice(0, limit)
    if (images.length) await accept(images, slot, response.call)
    received += images.length
    if (response.blocked) issue ||= '渠道审核拦截'
    if (!images.length) issue ||= '渠道未返回可用图片'
    if (mode === 'fixed' && images.length < size) issue ||= '渠道返回的图片少于本批请求数量'
    return images.length > 0 && !response.blocked && (mode !== 'fixed' || images.length === size)
  }

  if (mode === 'layers') {
    await attempt(1, Infinity, 0)
  } else if (mode === 'variable') {
    const maxCalls = Math.min(target, 8)
    for (let call = 0; call < maxCalls && received < target; call++) {
      if (!await attempt(1, target - received, received)) break
    }
  } else {
    let next = 0
    let stopped = false
    async function worker() {
      while (!stopped && next < target) {
        const slot = next
        const size = Math.min(maxBatch, target - next)
        next += size
        try {
          if (!await attempt(size, size, slot)) stopped = true
        } catch (error) {
          stopped = true
          throw error
        }
      }
    }
    const workers = await Promise.allSettled([worker(), worker()])
    for (const worker of workers) if (worker.status === 'rejected') throw worker.reason
  }
  const status = received === 0 ? 'failed'
    : (mode !== 'layers' && received < target) || issue ? 'partial' : 'completed'
  return { status, issue }
}

async function readJson(req, limit) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw httpError(413, '请求过大，请减少或压缩参考图后重试。')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

async function readSpec(req) {
  const spec = await readJson(req, 64 * 1024 * 1024)
  const url = new URL(spec.url)
  if (!modelDestination(url)) throw httpError(403, '该模型地址未获许可。使用本机或内网模型时，请先在启动后台时指定可信地址。')
  if (spec.promptHubsAsync) {
    const model = spec.body?.model
    const layers = spec.mode === 'layers'
    const firstBatch = spec.mode === 'fixed' ? Math.min(spec.target, spec.maxBatch) : 1
    if (url.href !== promptHubsEndpoint || spec.gemini || !promptHubsModels.includes(model) ||
        spec.maxBatch > promptHubsBatchLimit(model) || spec.body.n !== firstBatch || spec.references?.length !== 0 ||
        (layers && model !== 'nano-banana-3') || Boolean(spec.body.layer) !== layers) throw httpError(400, '无效的卡藏异步任务')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !(spec.gemini ? /\/models\/[\w.-]+:generateContent$/ : /\/images\/(generations|edits)$/).test(url.pathname) ||
      !idPattern.test(spec.id) || !Number.isInteger(spec.target) || spec.target < 1 || spec.target > 8 ||
      !['variable', 'fixed', 'layers'].includes(spec.mode) || !Number.isInteger(spec.maxBatch) ||
      spec.maxBatch < 1 || spec.maxBatch > 8 || (spec.gemini && spec.maxBatch > 1) ||
      typeof spec.key !== 'string' || !spec.key || !Array.isArray(spec.references) || !spec.body ||
      !Number.isInteger(spec.referenceLimit) || spec.referenceLimit < 1 || spec.referenceLimit > 16) throw httpError(400, '无效的生图任务')
  return spec
}

// Only the request fingerprint goes to disk. The workspace already retains the original
// prompt and references, and the browser supplies the channel credential on demand.
function taskPlan(spec) {
  const { target, maxBatch, hasReferences, referenceLimit } = spec
  return { target, maxBatch, hasReferences, referenceLimit, model: spec.body.model,
    digest: createHash('sha256').update(JSON.stringify(spec.body)).digest('hex') }
}

function variableUsed(state) {
  const fromCalls = state.calls.reduce((total, call) => {
    if (!call.saved) return total
    if (Number.isInteger(call.accepted)) return total + call.accepted
    const target = state.plan?.target ?? state.target
    return total + Math.max(0, Math.min(call.received ?? 1, target - call.slot))
  }, 0)
  const highestSlot = state.images.reduce((max, image) => Math.max(max, image.index + 1), 0)
  return Math.max(fromCalls, highestSlot)
}

function unsubmitted(state) {
  if (state.mode === 'layers') return state.calls.length ? 0 : 1
  const used = state.mode === 'variable' ? variableUsed(state)
    : state.calls.reduce((total, call) => total + call.requested, 0)
  return Math.max(0, state.plan.target - used)
}

function needsQuery(call) {
  return call.remoteId && !call.saved && !call.terminal
}

function expireStaleCalls(state, now = Date.now()) {
  for (const call of state.calls) {
    if (needsQuery(call) && recoveryExhausted(call, now)) {
      delete call.reconnecting
      delete call.authFailedFingerprint
      call.error = '卡藏任务等待超时，请核对渠道记录。'
      call.terminal = true
    }
  }
}

function checkpointStatus(state) {
  expireStaleCalls(state)
  const unresolved = state.calls.filter(call => !call.saved && !call.terminal)
  if (unresolved.some(needsQuery)) {
    return { status: 'recovering', issue: '等待恢复渠道任务…' }
  }
  if (unresolved.length) {
    return { status: 'paused', issue: '未收到渠道任务号，无法确认是否已扣费，已停止自动提交。' }
  }
  const failure = state.calls.find(call => call.terminal || call.error)
  if (failure) return { status: state.images.length ? 'partial' : 'failed', issue: failure.error || '渠道任务失败' }
  const remaining = unsubmitted(state)
  if (remaining) return { status: 'paused', remaining, issue: '还有 ' + remaining + ' 张未提交，已暂停。' }
  return { status: 'completed', issue: '' }
}

async function run(spec, dir, state, controller, action = 'start') {
  const save = journal(dir, state)
  try {
    await save()
    const request = (size, slot, previous) => {
      const send = async () => {
        controller.signal.throwIfAborted()
        const call = previous ?? { startedAt: Date.now(), requested: spec.gemini ? undefined : size, slot }
        if (!previous) {
          const sequence = state.calls.push(call)
          if (spec.promptHubsAsync) {
            call.idempotencyKey = spec.id + '-' + sequence
          }
          // Record every call before submitting, including synchronous channels.
          await save()
        } else {
          delete call.code
          delete call.error
          delete call.duration
          delete call.reconnecting
          delete call.authFailedFingerprint
          call.recoveries = (call.recoveries ?? 0) + 1
        }
        try {
          const json = spec.promptHubsAsync
            ? await promptHubsImages(spec, call.idempotencyKey, call, controller.signal, save)
            : await upstream(spec, size, AbortSignal.any([controller.signal, AbortSignal.timeout(285000)]), call)
          const result = readImages(json, spec, call)
          if (spec.promptHubsAsync && !result.images.length) call.terminal = true
          return { ...result, call }
        } catch (error) {
          call.code = networkCode(error) || undefined
          const message = logText(error.message, spec.key).slice(0, 500) || '渠道请求失败'
          call.error ||= message
          if (spec.promptHubsAsync) {
            if (recoverablePoll(call, error)) {
              call.reconnecting = true
              if (call.http === 401 || call.http === 403) {
                call.authFailedFingerprint = keyFingerprint(spec.id, spec.key)
              }
            } else if (call.remoteId || call.remoteStatus === 'failed' ||
                (call.http >= 400 && call.http < 500 && call.http !== 408)) {
              delete call.reconnecting
              delete call.authFailedFingerprint
              if (error.name === 'TimeoutError') call.error = '卡藏任务等待超时，请核对渠道记录。'
              call.terminal = true
            }
          }
          if (error.name === 'TimeoutError') throw error
          throw new Error(message)
        } finally {
          if (!call.reconnecting) call.duration = Date.now() - call.startedAt
        }
      }
      return !previous
        ? (spec.hasReferences ? withReferenceSlot(spec.referenceLimit, controller.signal, send)
          : withTextImageSlot(maxTextImageCalls, controller.signal, send))
        : send()
    }
    const accept = async (images, slot, call) => {
      const items = []
      for (const [offset, image] of images.entries()) {
        const index = slot + offset
        if (image.bytes) await atomicWrite(join(dir, String(index)), image.bytes)
        const item = { index, mime: image.mime, url: image.url }
        items.push(item)
        state.images = state.images.filter(previous => previous.index !== index)
        state.images.push(item)
        state.images.sort((a, b) => a.index - b.index)
        await save()
      }
      controller.signal.throwIfAborted()
      call ??= state.calls.findLast(item => !item.saved && item.slot === slot) ?? state.calls.find(item => item.slot === slot)
      call.saved = true
      if (state.mode === 'variable') call.accepted = items.length
      if (state.mode === 'fixed' && items.length < call.requested) call.error ||= '渠道返回的图片少于本批请求数量'
      await save()
      await cacheImages(dir, state, controller.signal, save, items.filter(item => item.url && !item.mime))
    }
    if (action === 'recover') {
      // A restart can only query existing IDs. Never enter the paid scheduler here.
      await Promise.allSettled(state.calls.filter(needsQuery).map(async call => {
        const result = await request(call.requested, call.slot, call)
        const limit = state.mode === 'layers' ? Infinity : state.mode === 'fixed' ? call.requested : Math.max(0, state.plan.target - call.slot)
        const accepted = result.images.slice(0, limit)
        if (accepted.length) await accept(accepted, call.slot, call)
        else if (result.images.length) {
          call.saved = true
          if (state.mode === 'variable') call.accepted = 0
          await save()
        }
      }))
      applyStatus(state, checkpointStatus(state))
    } else {
      const offset = action === 'continue'
        ? (state.mode === 'layers' ? 0 : spec.target - unsubmitted(state))
        : 0
      const result = await scheduleImages({ ...spec, target: state.mode === 'layers' ? spec.target : spec.target - offset },
        (size, slot) => request(size, slot + offset), (images, slot, call) => accept(images, slot + offset, call), controller.signal)
      applyStatus(state, spec.promptHubsAsync && state.calls.some(call => !call.saved && !call.terminal)
        ? checkpointStatus(state)
        : result.status === 'failed' && state.images.length
          ? { status: 'partial', issue: result.issue }
          : result)
    }
  } catch {
    if (spec.promptHubsAsync && !controller.signal.aborted) applyStatus(state, checkpointStatus(state))
    else {
      state.status = state.images.length ? 'partial' : 'failed'
      state.issue = controller.signal.aborted ? '任务已取消' : '后台任务中断'
    }
  } finally {
    if (!controller.signal.aborted) {
      // Downloads may have failed after the generation itself succeeded. Keep the
      // receipt and retry only the download, never submit another paid generation.
      await cacheImages(dir, state, controller.signal, save, [])
      finishTimestamp(state)
    }
    try { await save() } finally {
      try { if (controller.signal.aborted) await rm(dir, { recursive: true, force: true }) }
      finally { active.delete(spec.id) }
    }
  }
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

function sendImage(res, bytes, mime) {
  if (mime === 'image/svg+xml') {
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")
  }
  res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' })
  res.end(bytes)
}

// A historic log may outlive its local task. Never submit, restart, or edit a
// generation here. The only authenticated request is a GET to the fixed API.
async function redownload(req, res) {
  const { remoteId, key, index } = await readJson(req, 8192)
  if (typeof remoteId !== 'string' || !/^task_[\w-]{1,186}$/.test(remoteId) ||
      typeof key !== 'string' || !key.trim() || !Number.isInteger(index) || index < 0 || index >= 16) {
    throw httpError(400, '原任务信息不完整。')
  }
  const controller = new AbortController()
  res.once('close', () => controller.abort())
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
  try {
    const url = new URL('/v1/tasks/' + remoteId, promptHubsEndpoint)
    const response = await modelFetch(url.href, {
      method: 'GET', headers: { accept: 'application/json', authorization: 'Bearer ' + key },
      signal, redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      if ([401, 403].includes(response.status)) throw httpError(403, '请使用生成时的卡藏渠道和密钥。')
      if ([404, 410].includes(response.status)) throw httpError(404, '卡藏未找到原任务，记录可能已过期。')
      throw httpError(502, '查询原任务失败，请稍后重试。')
    }
    const result = await response.json()
    const data = result?.data ?? result?.result?.data
    if ((result?.task_id && result.task_id !== remoteId) || (result?.status && result.status !== 'completed') ||
        !Array.isArray(data) || !data[index]) throw httpError(409, '卡藏没有返回该张原图。')
    const [item] = readImages({ data: [data[index]] }, { key }, {}).images
    if (!item) throw httpError(502, '卡藏没有返回有效图片。')
    const { bytes, mime } = item.url ? await downloadImage(item.url, signal) : item
    sendImage(res, bytes, mime)
  } catch (error) {
    if (res.destroyed) return
    if (error.expose) throw error
    throw httpError(502, error.permanent ? error.message : '原图暂时无法取回，请稍后重试。')
  }
}

function launch(spec, dir, state, action) {
  const controller = new AbortController()
  state.status = 'running'
  state.issue = ''
  delete state.remaining
  active.set(spec.id, { kind: 'run', controller, state, dir, published: structuredClone(state) })
  void run(spec, dir, state, controller, action).catch(() => {})
}

async function taskDirectory(id) {
  if (active.has(id)) return active.get(id).dir
  return store.directory(id)
}

async function restore(req, res, dir, id, action) {
  const input = action === 'continue' ? await readSpec(req) : await readJson(req, 8192)
  const existing = active.get(id)
  if (existing && existing.kind !== 'cache') {
    return json(res, 200, { id })
  }
  const readDiskState = async () => JSON.parse(await readFile(join(dir, 'task.json'), 'utf8'))
  const validate = state => {
    if (!state.plan || !['running', 'recovering', 'paused'].includes(state.status) ||
        typeof input.key !== 'string' || !input.key.trim()) {
      return { ok: false, status: 409, body: {} }
    }
    const snapshot = checkpointStatus(state)
    if (action === 'recover') {
      if (snapshot.status !== 'recovering' || input.model !== state.plan.model) {
        return { ok: false, status: 409, body: {} }
      }
      return { ok: true }
    }
    if (!snapshot.remaining || !input.promptHubsAsync || input.id !== id || input.mode !== state.mode ||
        input.target !== state.plan.target || input.maxBatch !== state.plan.maxBatch ||
        taskPlan(input).digest !== state.plan.digest || input.confirmRemaining !== snapshot.remaining) {
      return { ok: false, status: 409, body: { error: '原任务或参数已变化，未提交新图片。' } }
    }
    return { ok: true }
  }
  let state = existing ? structuredClone(existing.published) : await readDiskState()
  const before = existing ? '' : JSON.stringify(state)
  if (!existing) restartedState(state)
  let check = validate(state)
  if (!check.ok) {
    if (!existing && before !== JSON.stringify(state)) {
      finishTimestamp(state)
      await journal(dir, state)()
    }
    return json(res, check.status, check.body)
  }
  if (existing?.kind === 'cache') {
    existing.controller.abort('yield')
    await existing.done
    state = await readDiskState()
    restartedState(state)
    check = validate(state)
    if (!check.ok) {
      finishTimestamp(state)
      await journal(dir, state)()
      return json(res, check.status, check.body)
    }
  }
  if (action === 'recover') launch({ id, key: input.key, promptHubsAsync: true }, dir, state, action)
  else launch(input, dir, state, action)
  return json(res, 202, { id })
}

export async function imageTasks(req, res, next) {
  const path = (req.url || '').split('?')[0]
  if (!/^\/api\/image-tasks(?:\/|$)/.test(path)) return next()
  const origin = req.headers.origin
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
  if (!(peer === '::1' || /^127\./.test(peer)) || !localHost.test(req.headers.host || '') || (origin && !canvasOrigin(origin))) {
    return json(res, 403, { error: '仅接受本机画布请求' })
  }
  if (origin) res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Headers': 'Content-Type, X-Canvas-Task, X-Canvas-Session', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS' })
    return res.end()
  }
  if (req.headers['x-canvas-task'] !== '1') return json(res, 403, {})
  const [, , , id, file, ...rest] = path.split('/')
  try {
    if (!id && req.method === 'GET') return json(res, 200, {
      imageTasks: true, sessionRequired: true, detectsImageFormats: true, promptHubsAsync: true, promptHubsModels, taskRecovery: true,
      durableResults: true, singleExecutor: true, publicImageDownloads: true, promptHubsRedownload: true,
    })
    if (path === '/api/image-tasks/redownload' && req.method === 'POST') return await redownload(req, res)
    if (!id && req.method === 'POST') {
      const spec = await readSpec(req)
      return await withTask(spec.id, async () => {
        await mkdir(store.root, { recursive: true, mode: 0o700 })
        const dir = await taskDirectory(spec.id)
        try { await readFile(join(dir, 'task.json')); return json(res, 200, { id: spec.id }) }
        catch (error) { if (error.code !== 'ENOENT') throw error }
        const usage = await store.entries()
        if (usage.reduce((sum, task) => sum + task.bytes, 0) >= retention.maxBytes) {
          return json(res, 507, { error: '本机待保存任务已达到容量上限，请先领取或清理已有任务。' })
        }
        try { await mkdir(dir, { mode: 0o700 }) } catch (error) {
          if (error.code === 'EEXIST') return json(res, 409, { error: '任务记录不完整，已停止提交，请检查本机任务目录。' })
          throw error
        }
        const state = { version: 2, channel: spec.promptHubsAsync ? 'prompt-hubs' : 'sync', createdAt: Date.now(),
          target: spec.target, mode: spec.mode, status: 'running', issue: '', images: [], calls: [] }
        if (spec.promptHubsAsync) state.plan = taskPlan(spec)
        // A successful POST always has a durable receipt, even if the process exits immediately.
        try { await journal(dir, state)() }
        catch (error) { await rm(dir, { recursive: true, force: true }); throw error }
        launch(spec, dir, state, 'start')
        return json(res, 202, { id: spec.id })
      })
    }
    if (!idPattern.test(id || '') || rest.length) return json(res, 404, {})
    return await withTask(id, async () => {
      const dir = await taskDirectory(id)
      if (req.method === 'POST' && (file === 'recover' || file === 'continue')) return await restore(req, res, dir, id, file)
      if (file !== undefined && !/^\d+$/.test(file)) return json(res, 404, {})
      const job = active.get(id)
      if (req.method === 'DELETE' && !file) {
        if (job) job.controller.abort()
        else await rm(dir, { recursive: true, force: true })
        return json(res, 200, {})
      }
      if (req.method !== 'GET') return json(res, 405, {})
      const state = job?.published ?? JSON.parse(await readFile(join(dir, 'task.json'), 'utf8'))
      if (file === undefined) {
        if (!job) {
          const before = JSON.stringify(state)
          await repairCachedImages(dir, state)
          restartedState(state)
          if (before !== JSON.stringify(state)) await journal(dir, state)()
          launchCache(id, dir, state)
        }
        // A URL receipt is not a delivered image. The frontend must not acknowledge
        // and delete it before the bytes are safely cached.
        return json(res, 200, { ...state, images: state.images.filter(image => !image.url || image.mime),
          pendingImages: pendingImages(state).length })
      }
      const item = state.images.find(image => image.index === Number(file))
      if (!item?.mime) return json(res, 404, {})
      const bytes = await readFile(join(dir, file))
      // Old journals may have been created before SVG validation.
      const mime = safeImageMime(bytes)
      if (!mime) return json(res, 415, { error: '图片格式不支持或包含不安全内容。' })
      sendImage(res, bytes, mime)
    })
  } catch (error) {
    if (error?.expose) return json(res, error.status || 400, { error: error.message })
    return json(res, error.code === 'ENOENT' ? 404 : 400, { error: '无法读取或创建生图任务' })
  }
}
