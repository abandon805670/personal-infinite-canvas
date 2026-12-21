export const proxyStorageKey = 'infinite-canvas.local-proxy'
export const proxyCommand = 'npm run proxy'
export const defaultProxyAddress = 'http://127.0.0.1:23211'
export interface ProxyState { enabled: boolean; address: string }

export function proxyOrigin(address: string) {
  const input = address.trim() || defaultProxyAddress
  const url = /^https?:\/\/[^/\\\s]/i.test(input) && !/[\s\\?#@]/.test(input) && URL.canParse(input) ? new URL(input) : undefined
  if (!url || !['http:', 'https:'].includes(url.protocol) ||
      !(/^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('请输入本机代理的完整地址，例如 ' + defaultProxyAddress + '。')
  }
  return url.origin
}

export function readProxySettings(): ProxyState {
  const defaults = { enabled: false, address: defaultProxyAddress }
  try {
    const stored = JSON.parse(localStorage.getItem(proxyStorageKey) ?? 'null')
    if (stored && typeof stored.enabled === 'boolean' && typeof stored.address === 'string') {
      return { enabled: stored.enabled, address: proxyOrigin(stored.address) }
    }
  } catch {
    // The in-session switches still work when browser storage is unavailable.
  }
  return defaults
}

export function saveProxySettings(value: ProxyState) {
  try {
    const address = value.enabled ? proxyOrigin(value.address) : readProxySettings().address
    localStorage.setItem(proxyStorageKey, JSON.stringify({ enabled: value.enabled, address }))
  } catch {
    // Keep the last valid local address while the field is being edited.
  }
}

const requestDefaults = { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' } as const

const sessions = new Map<string, string>()
const codePattern = /^[a-f0-9]{48}$/
const sessionKey = (origin: string) => 'infinite-canvas.session:' + origin

function rememberCode(origin: string, code: string) {
  sessions.set(origin, code)
  try { window.sessionStorage.setItem(sessionKey(origin), code) } catch { /* In-memory pairing still works. */ }
}

function pairedCode(origin: string) {
  const current = sessions.get(origin)
  if (current) return current
  try { return window.sessionStorage.getItem(sessionKey(origin)) } catch { return null }
}

export const pairingHint = '请用启动链接打开画布，或到「设置 → 本地代理」填写本次连接码并测试连接。'

export async function pairOnLaunch() {
  const ticket = /^#canvas-pair=([a-f0-9]{48})$/.exec(location.hash)?.[1]
  if (!ticket) return
  history.replaceState(history.state, '', location.pathname + location.search)
  const origin = proxyOrigin(location.origin)
  const response = await fetch(origin + '/api/canvas-session', {
    ...requestDefaults, method: 'POST', headers: { 'X-Canvas-Pair': ticket }, signal: AbortSignal.timeout(6000),
  })
  if (!response.ok) throw new Error(pairingHint)
  const { code, port } = await response.json()
  if (typeof code !== 'string' || !codePattern.test(code) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(pairingHint)
  }
  rememberCode(origin, code)
  rememberCode(proxyOrigin('http://127.0.0.1:' + port), code)
}

// Scope pairing to the exact local origin, never a channel, redirect or imported proxy.
export async function canvasRequest(address: string, init: RequestInit = {}, suppliedCode?: string) {
  const url = new URL(address)
  const origin = proxyOrigin(url.origin)
  if (url.username || url.password || url.protocol !== new URL(origin).protocol) throw new Error('本机服务地址无效。')
  const headers = new Headers(init.headers)
  headers.set('X-Canvas-Task', '1')
  const code = suppliedCode || pairedCode(origin)
  if (code && codePattern.test(code)) headers.set('X-Canvas-Session', code)
  else if (origin !== window.location.origin) return new Response(null, { status: 401 })
  return fetch(address, { ...init, ...requestDefaults, headers })
}

export async function testLocalProxy(address: string, signal?: AbortSignal, input = '') {
  const origin = proxyOrigin(address)
  const timeout = AbortSignal.timeout(5000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let identity: { taskServiceVersion?: number; app?: string; proxy?: string; version?: string; imageGeneration?: boolean; textGeneration?: boolean } | undefined
  try {
    const response = await fetch(origin + '/', { ...requestDefaults, signal: requestSignal })
    if (response.ok) identity = await response.json().catch(() => undefined)
  } catch (error) {
    if (signal?.aborted) throw error
    if (!timeout.aborted) throw new Error('无法连接本地代理，请确认终端里的服务正在运行。')
  }
  if (timeout.aborted) throw new Error('本地代理连接超时，请检查地址与端口。')
  if (typeof identity?.proxy === 'string' && identity.proxy.endsWith('/canvas-proxy')) {
    throw new Error('检测到旧的 Canvas Proxy。请使用页面的启动命令和新代理地址。')
  }
  if (identity?.app !== 'personal-infinite-canvas' || identity.proxy !== 'canvas-local-proxy') {
    throw new Error('这个地址返回的服务与项目的本地代理不匹配。')
  }
  if (identity.taskServiceVersion !== 4) throw new Error('请等当前任务结束后停止旧版代理，再重新启动画布。')
  const code = input.trim()
  if (code && !codePattern.test(code)) throw new Error('连接码格式不正确，请复制终端中的完整连接码。')
  const result = await canvasRequest(origin + '/api/image-tasks', { signal: requestSignal }, code)
  if (!result.ok || !(await result.json()).sessionRequired) throw new Error(pairingHint)
  if (code) {
    rememberCode(origin, code)
    rememberCode(proxyOrigin(window.location.origin), code)
  }
  const version = typeof identity.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(identity.version)
    ? identity.version : undefined
  return { origin, version, imageGeneration: identity.imageGeneration === true, textGeneration: identity.textGeneration === true }
}

export async function serviceRequest(proxy: ProxyState, signal?: AbortSignal, mode?: 'image-generation' | 'text-generation') {
  const connection = proxy.enabled ? await testLocalProxy(proxy.address, signal) : undefined
  if (connection && mode === 'image-generation' && !connection.imageGeneration) {
    throw new Error('本地代理仍是旧版本，请在终端停止后重新运行 npm run proxy。')
  }
  if (connection && mode === 'text-generation' && !connection.textGeneration) {
    throw new Error('请重启本地代理以启用文本生成。')
  }
  return (target: URL, init?: RequestInit) =>
    connection ? canvasRequest(connection.origin + '/' + target.href, { ...init, signal })
      : fetch(target, { ...init, ...requestDefaults, signal })
}
