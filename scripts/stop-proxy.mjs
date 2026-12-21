import { setTimeout as delay } from 'node:timers/promises'
import { compatibleService, probeTaskService } from './task-service.mjs'
import { storageIdentity } from './task-store.mjs'

// SIGTERM only requests shutdown. Wait for the old listener to release the port.
async function waitForStop(pid) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    await delay(50)
    let current
    try { current = await probeTaskService() }
    catch { continue } // A closing socket can briefly reset a probe.
    if (!current) return
    if (current.pid !== pid) throw new Error('原后台已退出，但端口已被其他服务占用。')
  }
  throw new Error('已请求停止后台，尚未确认端口释放，请稍后检查。')
}

try {
  const identity = await probeTaskService()
  if (!identity) console.log('本地任务后台未运行。')
  else {
    const storage = await storageIdentity()
    const previous = identity.app === 'personal-infinite-canvas' && identity.proxy === 'canvas-local-proxy' &&
      identity.taskStorage === storage && [2, 3].includes(identity.taskServiceVersion)
    if ((!previous && !compatibleService(identity, storage)) || !Number.isInteger(identity.pid) || identity.pid < 2) {
      throw new Error('端口上的服务不是当前任务后台，请在原终端停止旧代理。')
    }
    process.kill(identity.pid, 'SIGTERM')
    await waitForStop(identity.pid)
    console.log('已停止本地任务后台，已落盘的结果仍保留。')
  }
} catch (error) { console.error(error.message); process.exitCode = 1 }
