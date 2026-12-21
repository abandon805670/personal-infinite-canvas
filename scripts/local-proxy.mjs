import { canvasOrigin, localHost } from './canvas-origin.mjs'
import { matchesCode, readSession, showPairingCode, startSession } from './canvas-session.mjs'
import { modelDestination, modelFetch } from './model-request.mjs'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import lockfile from 'proper-lockfile'

import { imageTasks, initializeImageTasks, maintainImageTasks } from './image-tasks.mjs'
import { networkCode } from './request-diagnostics.mjs'
import { storageIdentity, taskRoot } from './task-store.mjs'
import { compatibleService, probeTaskService, taskServiceVersion } from './task-service.mjs'

const port = Number(process.env.CANVAS_PROXY_PORT ?? 23211)
const capabilities = { app: 'personal-infinite-canvas', proxy: 'canvas-local-proxy', version: '1.5.0',
  imageGeneration: true, textGeneration: true, taskServiceVersion }
const proxyIdentity = { ...capabilities, taskStorage: await storageIdentity(), pid: process.pid }
let session
const forwardedHeaders = ['accept', 'authorization', 'x-goog-api-key', 'content-type']
const maxBodyBytes = 64 * 1024 * 1024

function targetEndpoint(path) {
  const target = path.slice(1)
  const url = URL.canParse(target) ? new URL(target) : undefined
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return
  if (url.pathname.endsWith('/models') && [...url.searchParams.keys()].every((key) => key === 'pageSize' || key === 'pageToken')) {
    return { url, method: 'GET' }
  }
  if (!url.search && /\/(?:images\/(?:generations|edits)|chat\/completions|models\/[\w.-]+:generateContent)$/.test(url.pathname)) {
    return { url, method: 'POST' }
  }
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxBodyBytes) return
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Vary', 'Origin')
  const origin = request.headers.origin
  if (!localHost.test(request.headers.host || '')) return sendJson(response, 403, {})
  const fromCanvas = canvasOrigin(origin)
  if (fromCanvas) response.setHeader('Access-Control-Allow-Origin', origin)

  const path = request.url ?? '/'
  if (path === '/' && request.method === 'GET' && (fromCanvas || !origin)) {
    sendJson(response, 200, fromCanvas ? capabilities : proxyIdentity)
    return
  }
  // OPTIONS only negotiates CORS. Every task and model request also needs
  // the per-launch secret, including requests without a browser Origin.
  if (origin && !fromCanvas) return sendJson(response, 403, {})
  if (request.method !== 'OPTIONS' && (request.headers['x-canvas-task'] !== '1' ||
      !matchesCode(request.headers['x-canvas-session'], session))) {
    return sendJson(response, 401, { error: '请使用启动链接打开画布，或在本地代理设置中输入新连接码。' })
  }
  if (path.startsWith('/api/image-tasks')) return imageTasks(request, response, () => sendJson(response, 404, {}))
  if (!fromCanvas) {
    sendJson(response, 403, { error: 'Canvas proxy only accepts requests from local browser origins' })
    return
  }
  const target = targetEndpoint(path)
  if (!target) {
    sendJson(response, 400, { error: 'An HTTP(S) model list or generation endpoint is required' })
    return
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Methods': target.method + ', OPTIONS',
      'Access-Control-Allow-Headers': [...forwardedHeaders, 'x-canvas-task', 'x-canvas-session'].join(', '),
      'Access-Control-Max-Age': '600',
    })
    response.end()
    return
  }
  if (request.method !== target.method) {
    sendJson(response, 405, { error: 'This endpoint does not accept the requested method' })
    return
  }

  if (!modelDestination(target.url)) return sendJson(response, 403, { error: '本机或内网模型地址未获许可。' })
  const controller = new AbortController()
  const timeout = AbortSignal.timeout(target.method === 'POST' ? 285_000 : 18_000)
  response.once('close', () => controller.abort())
  const headers = new Headers()
  try {
    for (const header of forwardedHeaders) {
      const value = request.headers[header]
      if (typeof value === 'string' && (header !== 'content-type' || target.method === 'POST')) headers.set(header, value)
    }
    let body
    if (target.method === 'POST') {
      if (!/^(?:application\/json|multipart\/form-data)(?:;|$)/i.test(headers.get('content-type') ?? '')) {
        sendJson(response, 415, { error: 'Use JSON or multipart form data' })
        return
      }
      body = Number(request.headers['content-length']) > maxBodyBytes ? undefined : await readBody(request)
      if (!body) {
        response.setHeader('Connection', 'close')
        sendJson(response, 413, { error: 'Image request is too large' })
        return
      }
    }
    const upstream = await modelFetch(target.url, {
      method: target.method, body, headers, redirect: 'error', signal: AbortSignal.any([controller.signal, timeout]),
    })
    response.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), response)
    else response.end()
  } catch (error) {
    if (response.destroyed) return
    if (response.headersSent) response.destroy()
    else sendJson(response, timeout.aborted ? 504 : 502, { error: { message: 'Unable to complete the upstream request', code: networkCode(error) } })
  }
})

async function start() {
  let release
  for (let attempt = 0; attempt <= 32; attempt++) {
    const existing = await probeTaskService(port)
    if (existing) {
      if (!compatibleService(existing, proxyIdentity.taskStorage)) throw new Error('端口上的代理版本或任务目录不匹配，请先停止旧代理。')
      showPairingCode(await readSession(port, existing.pid))
      console.log(`Canvas 本地代理已在运行 http://127.0.0.1:${port}`)
      return
    }
    try {
      // The directory lock also prevents an executor on a different port from
      // opening the same store. Crashed owners expire; compromised owners exit.
      release = await lockfile.lock(taskRoot(), { stale: 30_000, update: 5000,
        onCompromised: () => { console.error('任务存储锁已失效，停止服务以保护任务记录。'); process.exit(1) } })
      break
    } catch (error) {
      if (error.code !== 'ELOCKED') throw error
      if (attempt === 32) throw new Error('任务目录正由另一个后台使用，请连接原后台或停止它后重试。')
      await delay(1000)
    }
  }
  try {
    await initializeImageTasks()
    session = await startSession(port)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    const maintenance = setInterval(() => {
      void maintainImageTasks().catch(() => console.error('任务存储维护失败，将在下一次检查时重试。'))
    }, 30_000)
    maintenance.unref()
    showPairingCode(session)
    console.log(`Canvas 本地代理已启动 http://127.0.0.1:${server.address().port}`)
  } catch (error) {
    await release()
    throw error
  }
}

start().catch(error => {
  console.error('本地代理启动失败：' + error.message)
  process.exitCode = 1
})
