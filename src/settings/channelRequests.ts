import { serviceAddress } from './serviceAddress'
import { serviceRequest } from '../serviceRequests'
import type { ProxyState } from '../serviceRequests'
import { findCatalogModel } from './channelData'
import type { Channel, ChannelModel } from './channelData'

export function geminiModelId(value: string) {
  const id = value.trim().replace(/^(?:models|google)\//i, '')
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') throw new Error('请检查 Gemini 模型 ID。')
  return id
}

// The editor can contain an incomplete address while the user is typing.
export function supportsBatchSelection(channel: Channel) {
  if (channel.protocol !== 'Gemini') return true
  try { return !channelEndpoint(channel).gemini } catch { return false }
}

export function channelEndpoint(channel: Channel) {
  const url = serviceAddress(channel.address)
  if (!url) {
    throw new Error('请填写渠道的 HTTP 或 HTTPS 接口地址，并在 API Key 字段填写密钥。')
  }
  const requestedPath = url.pathname.replace(/\/+$/, '')
  const modelListPath = requestedPath.endsWith('/models') ? requestedPath : undefined
  const path = requestedPath
    .replace(/\/(?:models(?:\/[^/]+:generateContent)?|images\/(?:generations|edits)|chat\/completions)$/, '')
  const gemini = channel.protocol === 'Gemini' && !path.endsWith('/openai')
  url.pathname = gemini
    ? /\/v\d+(?:beta\d*|alpha\d*)?$/.test(path) ? path : path + '/v1beta'
    : path || '/v1'
  return { url, gemini, modelListPath }
}

interface ModelList {
  data?: { id?: string; name?: string }[]
  models?: { name?: string; displayName?: string }[]
  nextPageToken?: string
}

// Match image-generation families by ID. Text models can also accept images as input.
function isGeminiImageModel(id: string) {
  const model = id.replace(/^(?:models|google)\//i, '')
  return /^gemini-\d+(?:\.\d+)*-(?:pro|flash(?:-lite)?)-image(?:-preview)?(?:-\d+)*$/i.test(model)
    || /^gemini-nano-banana(?:-\d+(?:\.\d+)*)?$/i.test(model)
}

export async function fetchChannelModels(channel: Channel, proxy: ProxyState, signal: AbortSignal) {
  const { url, gemini, modelListPath } = channelEndpoint(channel)
  url.pathname = modelListPath ?? url.pathname + '/models'
  const timeout = AbortSignal.timeout(20000)
  const requestSignal = AbortSignal.any([signal, timeout])
  const fetchModels = await serviceRequest(proxy, requestSignal)
  const headers = new Headers({ Accept: 'application/json' })
  const key = channel.key.trim()
  if (key) headers.set(gemini ? 'x-goog-api-key' : 'Authorization', gemini ? key : 'Bearer ' + key)
  const configured = new Map(channel.models.map((model) => [model.id, model]))
  const found = new Map<string, ChannelModel>()
  const seenTokens = new Set<string>()

  function addModel(id: unknown, name: unknown) {
    if (typeof id !== 'string' || !id.trim() || found.has(id)) return
    const saved = configured.get(id)
    const stock = findCatalogModel(id)
    const suppliedName = typeof name === 'string' ? name.trim() : ''
    const catalogName = stock?.name ?? (suppliedName && suppliedName !== id ? suppliedName : saved?.catalogName ?? id)
    found.set(id, {
      ...saved, id, catalogName, name: saved?.name ?? catalogName,
      capability: saved?.capability ?? stock?.capability ?? (isGeminiImageModel(id) ? '生图' : '文本'),
    })
  }

  if (gemini) url.searchParams.set('pageSize', '1000')
  while (true) {
    let response: Response
    try {
      response = await fetchModels(url, { headers })
    } catch (error) {
      if (signal.aborted) throw error
      if (timeout.aborted) throw new Error('获取模型列表超时。')
      throw new Error(proxy.enabled ? '无法通过本地代理获取模型，请检查代理与渠道地址。'
        : '无法连接渠道，请检查接口地址或启用本地代理。')
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error('渠道拒绝了请求，请检查 API Key 和权限。')
      throw new Error(`渠道模型请求失败（HTTP ${response.status}）。`)
    }
    const result: ModelList | null = await response.json().catch(() => null)
    if (timeout.aborted) throw new Error('获取模型列表超时。')
    if (Array.isArray(result?.data)) {
      for (const model of result.data) addModel(model?.id, model?.name)
    } else if (gemini && Array.isArray(result?.models)) {
      for (const model of result.models) {
        addModel(typeof model?.name === 'string' ? model.name.replace(/^models\//, '') : undefined, model?.displayName)
      }
    } else {
      throw new Error('渠道返回了无法识别的模型列表，请检查接口地址和协议。')
    }
    const token = gemini && result.nextPageToken
    if (typeof token !== 'string' || !token) break
    if (seenTokens.has(token)) throw new Error('渠道返回了重复的模型分页，请重试。')
    seenTokens.add(token)
    url.searchParams.set('pageToken', token)
  }
  return [...found.values()]
}
