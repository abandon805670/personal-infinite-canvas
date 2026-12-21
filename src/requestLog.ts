import { channelError, logText, networkCode } from '../scripts/request-diagnostics.mjs'
import { addRequest, updateRequest } from './requestLogStore'
import type { RequestCall, RequestEntry } from './requestLogStore'
import type { ImageGenerationDraft, TextGenerationDraft } from './projects'
import { channelModelRequest, imageQualityLevel, imageThinkingLevel, imageComplexityLevel, supportsImageComplexity } from './settings/imageModels'
import { isNanoBanana3 } from './settings/channelData'
import type { ChannelModelOption } from './settings/imageModels'

export function beginRequest(canvas: string, model: ChannelModelOption, draft: TextGenerationDraft | ImageGenerationDraft) {
  const id = crypto.randomUUID()
  const image = 'resolution' in draft
  const thinking = image && model.nativeGemini ? imageThinkingLevel(model, draft.thinkingLevel) : undefined
  let key = ''
  try { key = channelModelRequest(model, image ? '生图' : '文本').channel.key.trim() } catch { /* configuration error logged by caller */ }
  const clean = (text: string) => logText(text, key)
  void addRequest({
    id, startedAt: Date.now(), status: 'running', canvas: clean(canvas), channel: clean(model.channelName),
    model: clean(model.name), modelId: clean(model.id), protocol: model.nativeGemini ? 'Gemini' : 'OpenAI',
    kind: image ? '图片生成' : '文本生成', prompt: clean(draft.prompt), references: draft.references.length,
    ...(image ? { ratio: draft.ratio, resolution: draft.resolution, target: Number(draft.count), options: {
      ...(!model.nativeGemini ? { 精细度: imageQualityLevel(model, draft.detail) } : {}),
      ...(supportsImageComplexity(model) ? { 构图规划: imageComplexityLevel(draft.complexity) } : {}),
      ...(thinking ? { 思考级别: thinking } : {}),
      ...(isNanoBanana3(model.id) ? { 输出格式: draft.outputFormat ?? '自动' } : {}),
    } } : {}),
  })
  return id
}

// Only serialize the generated API body, never the spec, headers, binary files or endpoint.
export function recordParameters(id: string, body: object, key: string, transport: string, layers = false, promptHubsAsync = false) {
  let prompt = ''
  const parameters = JSON.stringify(body, (name, value) => {
    if (/^(?:key|api[_-]?key|x-goog-api-key|authorization|headers|token|password)$/i.test(name)) return undefined
    if (name === 'data' || name === 'image_url' || (name === 'image' && typeof value === 'string')) return '[图片已省略]'
    if (name === 'images' && Array.isArray(value)) return value.map(() => '[图片已省略]')
    if (typeof value !== 'string') return value
    if (name === 'prompt' || name === 'text' || name === 'content') {
      prompt = logText(value, key)
      return '[见提示词]'
    }
    return logText(value, key)
  }, 2)
  void updateRequest(id, { parameters, prompt, transport, ...(layers ? { kind: '图层拆分' } : {}),
    ...(promptHubsAsync && 'model' in body && typeof body.model === 'string'
      ? { protocol: 'OpenAI 兼容（异步）', modelId: logText(body.model, key) } : {}) })
}

const remoteLabels = { queued: '排队中', submitted: '已提交', processing: '生成中', completed: '已完成', failed: '失败' }

export function remoteTaskStatus(call?: RequestCall) {
  if (call?.reconnecting) return '正在重新连接卡藏…'
  if (!call?.remoteStatus) return ''
  return [remoteLabels[call.remoteStatus], call.progress].filter(Boolean).join(' ')
}

export function runningTaskStatus(calls?: RequestCall[]) {
  return remoteTaskStatus(calls?.find(call => call.duration === undefined && (call.remoteId || call.reconnecting)))
}

export function failRequest(id: string, error: unknown, cancelled = false) {
  const issue = cancelled ? '任务已取消' : error instanceof Error ? logText(error.message).slice(0, 500) : '请求失败，原因未知'
  void updateRequest(id, { status: cancelled ? 'cancelled' : 'failed', issue, finishedAt: Date.now() })
}

export function recordTextCall(id: string, startedAt: number, http?: number, error?: unknown, body?: unknown, key = '') {
  const call: RequestCall = { startedAt, duration: Date.now() - startedAt, http }
  if (error) {
    call.code = networkCode(error) || undefined
    call.error = channelError(body, key) || (error instanceof Error ? logText(error.message, key).slice(0, 500) : undefined)
  }
  void updateRequest(id, { calls: [call] })
}

export const statusLabels = {
  running: '生成中', saving: '正在保存图片', recovering: '等待恢复', paused: '已暂停', completed: '成功', partial: '部分成功', failed: '失败', cancelled: '已取消',
}

const networkReasons: Record<string, string> = {
  ECONNRESET: '连接被中途重置', UND_ERR_SOCKET: '连接意外断开', ECONNREFUSED: '目标服务拒绝连接',
  ENOTFOUND: '无法解析渠道域名', EAI_AGAIN: '域名解析暂时失败', ENETUNREACH: '网络不可达',
  TIMEOUT: '渠道响应超时', ETIMEDOUT: '连接超时', UND_ERR_CONNECT_TIMEOUT: '连接渠道超时',
  UND_ERR_HEADERS_TIMEOUT: '等待渠道响应超时', UND_ERR_BODY_TIMEOUT: '读取渠道返回内容超时',
  CERT_HAS_EXPIRED: '渠道证书已过期', UNABLE_TO_VERIFY_LEAF_SIGNATURE: '无法验证渠道证书',
}

const httpReasons: Record<number, string> = {
  400: '渠道认为请求参数有误', 401: '身份验证失败', 403: '渠道拒绝访问', 404: '渠道未找到请求的资源',
  408: '请求超时', 413: '提交的内容过大', 429: '请求受到限流或配额限制',
  500: '渠道内部错误', 502: '上游服务响应异常', 503: '服务暂时不可用', 504: '网关等待超时',
}

export function requestSummary(entry: RequestEntry) {
  const count = entry.formats?.length ?? 0
  const received = entry.kind === '图层拆分' ? '返回 ' + count + ' 个图层' : '返回 ' + count + ' 张'
  if (entry.status === 'paused' || entry.status === 'recovering' || entry.status === 'saving') {
    return [count ? '已' + received : '', entry.issue || statusLabels[entry.status]].filter(Boolean).join(' · ')
  }
  if (entry.status === 'partial') return (entry.kind === '图层拆分' ? '' : '请求 ' + entry.target + ' 张，') + received
  if (entry.status === 'completed') return entry.kind === '文本生成' ? '返回 ' + entry.characters + ' 个字符' : received
  if (entry.status === 'running') return count ? '已' + received : entry.issue || runningTaskStatus(entry.calls) || '等待返回'
  const failure = entry.calls?.find(call => call.code || call.error)
  if (failure?.code && networkReasons[failure.code]) return networkReasons[failure.code]
  if (failure?.http && failure.http >= 400) return (httpReasons[failure.http] ?? '请求失败') + '（HTTP ' + failure.http + '）'
  if (entry.issue === 'fetch failed') return '未收到渠道响应，具体原因未知'
  return entry.issue || '原因未知'
}
