import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { matchesCode, newCode, readSession, saveLaunchTicket } from './canvas-session.mjs'
import { localHost } from './canvas-origin.mjs'
import { storageIdentity, taskRoot } from './task-store.mjs'

export const taskServiceVersion = 4
export const taskServicePort = () => Number(process.env.CANVAS_PROXY_PORT || 23211)

export async function probeTaskService(port = taskServicePort()) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/', {
        headers: { connection: 'close' }, redirect: 'error', signal: AbortSignal.timeout(1000),
      })
      if (!response.ok) throw new Error()
      return await response.json()
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return
      if (attempt === 0 && ['ECONNRESET', 'UND_ERR_SOCKET'].includes(error.cause?.code)) {
        await delay(50)
        continue
      }
      throw new Error('本地任务服务端口无响应或已被其他程序占用，请检查端口 ' + port + '。')
    }
  }
}

export function compatibleService(identity, storageId) {
  return identity?.proxy === 'canvas-local-proxy' && identity.taskServiceVersion === taskServiceVersion && identity.taskStorage === storageId
}

export async function ensureTaskService(script, port = taskServicePort()) {
  const storageId = await storageIdentity()
  const existing = await probeTaskService(port)
  if (existing) {
    if (!compatibleService(existing, storageId)) throw new Error('本地代理版本或任务目录不匹配，请停止旧代理后重新启动画布。')
    return existing
  }
  const log = await open(join(taskRoot(), 'service.log'), 'a', 0o600)
  try {
    const child = spawn(process.execPath, [script], {
      detached: true, stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, CANVAS_PROXY_PORT: String(port) },
    })
    let failure
    child.on('error', error => { failure = error })
    child.once('exit', (code, signal) => {
      if (code || signal) failure = new Error('后台进程启动失败，请检查端口、任务目录和 service.log。')
    })
    child.unref()
    // Also tolerates two frontends starting the same service at the same time.
    for (let attempt = 0; attempt < 160; attempt++) {
      if (failure) throw failure
      await delay(250)
      const identity = await probeTaskService(port)
      if (identity) {
        if (!compatibleService(identity, storageId)) throw new Error('本地任务服务版本或任务目录不匹配。')
        return identity
      }
    }
    throw new Error('本地任务服务未能启动，请查看 ' + join(taskRoot(), 'service.log'))
  } finally { await log.close() }
}

// Both Vite hosts forward to one standalone executor; neither imports image-tasks.mjs.
export function imageTaskPlugin() {
  let script
  let starting
  const port = taskServicePort()
  const ready = () => starting ??= ensureTaskService(script, port).catch(error => { starting = undefined; throw error })
  const install = async server => {
    // The fragment is never sent in an HTTP URL. Redeem a launch ticket
    // once only, without exposing the executor credential through the index.
    let ticket = newCode()
    const options = 'openBrowser' in server ? server.config.server : server.config.preview
    const local = !options.host || (typeof options.host === 'string' && localHost.test(options.host))
    const autoOpen = local && options.open === true
    let saving = Promise.resolve()
    const saveTicket = () => {
      const address = server.httpServer?.address()
      if (!local || !address?.port) return
      const next = ticket
      saving = saving.then(() => saveLaunchTicket(address.port, next)).catch(() => {
        console.warn('下次打开画布时，可能需要在本地代理设置中手动配对。')
      })
      return saving
    }
    if (autoOpen) options.open = '/#canvas-pair=' + ticket
    if (local) server.httpServer?.once('listening', () => {
      void saveTicket()
      const address = server.resolvedUrls?.local[0]
      if (address && !options.open && process.stdout.isTTY) {
        console.log('请打开画布专用链接（一次有效，请勿分享）：' + address + '#canvas-pair=' + ticket)
      }
    })
    // Keep local editing available while the task service is unavailable.
    await Promise.race([
      ready().catch(error => console.warn('生图后台暂不可用：' + error.message)),
      delay(1200, undefined, { ref: false }),
    ])
    server.middlewares.use(async (req, res, next) => {
      const pairing = req.url === '/api/canvas-session'
      if (!pairing && !/^\/api\/image-tasks(?:\/|\?|$)/.test(req.url || '')) return next()
      const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
      const origin = req.headers.origin
      if (!(peer === '::1' || /^127\./.test(peer)) || !localHost.test(req.headers.host || '') ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
          (origin && origin !== (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host)) {
        res.writeHead(403)
        return res.end()
      }
      if (pairing) {
        res.setHeader('Cache-Control', 'no-store')
        if (!ticket || req.method !== 'POST' || !origin || !matchesCode(req.headers['x-canvas-pair'], ticket)) {
          return res.writeHead(403).end()
        }
        ticket = newCode()
        if (autoOpen) options.open = '/#canvas-pair=' + ticket
        await saveTicket()
      }
      try {
        const identity = await ready()
        const code = await readSession(port, identity.pid)
        if (pairing) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ code, port }))
        }
        if (!matchesCode(req.headers['x-canvas-session'], code)) return res.writeHead(401).end()
      } catch (error) {
        starting = undefined
        res.writeHead(503, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: error.message }))
      }
      const headers = { ...req.headers, host: '127.0.0.1:' + port }
      // The browser origin was checked against the actual frontend above.
      delete headers.origin
      const upstream = request({ hostname: '127.0.0.1', port, path: req.url, method: req.method, headers }, response => {
        res.writeHead(response.statusCode, response.headers)
        response.pipe(res)
      })
      upstream.on('error', () => {
        starting = undefined
        if (res.headersSent) res.destroy()
        else { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: '本地任务服务已断开，正在等待重新连接。' })) }
      })
      req.on('aborted', () => upstream.destroy())
      res.on('close', () => upstream.destroy())
      req.pipe(upstream)
    })
  }
  return { name: 'canvas-image-tasks', configResolved: config => { script = join(config.root, 'scripts/local-proxy.mjs') },
    configureServer: install, configurePreviewServer: install }
}
