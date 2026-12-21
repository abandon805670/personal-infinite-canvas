import type { CanvasPoint, ImageSize } from '../projects'

export interface PluginManifest {
  apiVersion: 1
  id: string
  name: string
  version: string
  description: string
}

export interface InstalledPlugin extends PluginManifest {
  source: string
}

export interface PluginNode extends CanvasPoint, ImageSize {
  id: string
  type: '图片' | '文本' | '视频' | '音频'
  name: string
  text?: string
}

export interface PluginCanvas {
  name: string
  center: CanvasPoint
  nodes: PluginNode[]
}

export type PluginAction = CanvasPoint & (
  | { type: 'addText'; name: string; text: string }
  | { type: 'moveNode'; id: string }
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLabel(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
}

export function parseManifest(value: unknown): PluginManifest {
  if (!isRecord(value) || value.apiVersion !== 1) throw new Error('插件需要声明 apiVersion 为 1。')
  const { id, name, version, description = '' } = value
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id)) throw new Error('插件 ID 格式无效。')
  if (!isLabel(name, 64) || !isLabel(version, 32) || typeof description !== 'string' || description.length > 240) {
    throw new Error('请检查插件名称、版本和说明。')
  }
  return { apiVersion: 1, id, name: name.trim(), version: version.trim(), description: description.trim() }
}

export function parseActions(value: unknown, canvas: PluginCanvas): PluginAction[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('run(canvas) 需要返回最多 1000 项操作的数组。')
  const nodeIds = new Set(canvas.nodes.map(node => node.id))
  return value.map((action: unknown, i) => {
    if (isRecord(action)) {
      const { type, x, y, name = 'Text', text, id } = action
      if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
        if (type === 'addText' && isLabel(name, 120) && typeof text === 'string' && text.length <= 32000) {
          return { type, name, text, x, y }
        }
        if (type === 'moveNode' && typeof id === 'string' && nodeIds.has(id)) return { type, id, x, y }
      }
    }
    throw new Error(`第 ${i + 1} 项操作无效，请检查类型、节点和坐标。`)
  })
}

function evaluate(source: string, signal: AbortSignal, canvas?: PluginCanvas): Promise<unknown> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./plugin.worker.ts', import.meta.url), { type: 'module' })
    const timer = window.setTimeout(() => fail(new Error('插件运行超时。')), 8000)
    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.terminate()
    }
    function fail(error: unknown) { cleanup(); reject(error) }
    function abort() { fail(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = () => fail(new Error('无法启动插件运行环境。'))
    worker.onmessageerror = () => fail(new Error('无法读取插件结果。'))
    worker.onmessage = ({ data }) => {
      cleanup()
      if (data.ok) resolve(data.value)
      else reject(new Error(data.error))
    }
    try { worker.postMessage({ source, canvas }) } catch (error) { fail(error) }
  })
}

export async function inspectPlugin(source: string, signal: AbortSignal): Promise<InstalledPlugin> {
  if (new Blob([source]).size > 256 * 1024) throw new Error('插件文件大小上限为 256 KB。')
  return { ...parseManifest(await evaluate(source, signal)), source }
}

export async function executePlugin(plugin: InstalledPlugin, canvas: PluginCanvas, signal: AbortSignal) {
  return parseActions(await evaluate(plugin.source, signal, canvas), canvas)
}
