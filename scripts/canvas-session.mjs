import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, taskRoot } from './task-store.mjs'

export const newCode = () => randomBytes(24).toString('hex')
export function matchesCode(received, expected) {
  return typeof received === 'string' && /^[a-f0-9]{48}$/.test(received) &&
    timingSafeEqual(Buffer.from(received), Buffer.from(expected))
}

// Only the executor holding the task lock can replace this file (mode 0600).
// Never add the session to the HTTP health response or service.log.
const path = () => join(taskRoot(), '.canvas-session')
export async function startSession(port) {
  const code = newCode()
  await atomicWrite(path(), JSON.stringify({ code, port, pid: process.pid }))
  return code
}

export async function readSession(port, pid) {
  const session = JSON.parse(await readFile(path(), 'utf8'))
  if (session.pid !== pid || session.port !== port || !/^[a-f0-9]{48}$/.test(session.code)) {
    throw new Error('本机连接码已失效，请重新启动画布。')
  }
  return session.code
}

// The desktop launcher can reopen an existing local frontend. Persist only
// the next single-use ticket, never the backend code in the launch URL.
const launchFile = port => join(taskRoot(), '.canvas-session.launch-' + port)
export const saveLaunchTicket = (port, ticket) => atomicWrite(launchFile(port), ticket)
export async function launchFragment(port) {
  const ticket = await readFile(launchFile(port), 'utf8').catch(() => '')
  return /^[a-f0-9]{48}$/.test(ticket) ? '#canvas-pair=' + ticket : ''
}

export function showPairingCode(code) {
  if (process.stdout.isTTY) console.log('画布连接码（仅在自己的画布设置中填写，请勿分享）：' + code)
}
