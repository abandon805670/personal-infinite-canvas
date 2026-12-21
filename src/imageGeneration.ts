import { identifyImageBlob } from '../scripts/image-mime.mjs'
import { promptHubsBatchLimit, promptHubsModelId } from '../scripts/prompt-hubs-models.mjs'
import { imageRatio } from './imageCardGeometry'
import type { ImageGenerationDraft, ImageReference } from './projects'
import { canvasRequest, pairingHint, proxyOrigin } from './serviceRequests'
import { isNanoBanana3 } from './settings/channelData'
import { channelEndpoint, geminiModelId } from './settings/channelRequests'
import { channelModelRequest, imageComplexityLevel, imageQualityLevel, imageThinkingLevel, imageThinkingOptions, supportsImageComplexity } from './settings/imageModels'
import type { ImageModelOption } from './settings/imageModels'
import { imageCounts } from './settings/preferencesData'
import type { RequestCall } from './requestLogStore'

export type ImageGenerationStatus = { message: string } & (
  | { running: true; upstreamIds: ReadonlySet<string>; queued?: boolean; recovery?: {
      label: '已暂停' | '等待恢复' | '正在保存'; resume?: () => void; resumeLabel?: string; resumeTitle?: string; stop: () => void
    } }
  | { running: false; completed?: true }
)

const complexityLevels = { 低: 'low', 中: 'medium', 高: 'high' } as const
const qualityLevels: Record<string, string> = { 自动: 'auto', 低: 'low', 中: 'medium', 标准: 'medium', 高: 'high', 超高: 'xhigh', 极致: 'max' }
const imageThinkingLevels: Partial<Record<string, string>> = { 低: 'MINIMAL', 中: 'MEDIUM', 高: 'HIGH' }
const resolutions: Record<string, number> = { '1K': 1024, '2K': 2048, '4K': 3840 }
const olderGptSizes: Partial<Record<string, string>> = { 自适应: 'auto', '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' }
const imageMimes = /^(?:image\/(?:png|jpe?g|webp|gif|bmp|avif|heic|heif))$/i


function openAiSize(draft: ImageGenerationDraft, model: string) {
  const { label, width, height } = imageRatio(draft.ratio)
  if (draft.resolution === '8K') {
    if (label === '自适应') throw new Error('选择 8K 时，请为此渠道指定宽高比。')
    const scale = 7680 / Math.max(width, height)
    const edge = (value: number) => Math.round(value * scale / 16) * 16
    return `${edge(width)}x${edge(height)}`
  }
  const resolution = resolutions[draft.resolution] ?? resolutions['1K']
  if (/^gpt-image-1(?:[.-]|$)/.test(model)) {
    const size = olderGptSizes[label]
    if (resolution !== 1024 || !size) {
      throw new Error('这个模型只支持 1K 下的自适应、1:1、3:2 或 2:3。')
    }
    return size
  }
  if (label === '自适应') {
    if (resolution !== 1024) throw new Error('选择 2K 或 4K 时，请为此模型指定宽高比。')
    return 'auto'
  }
  // The requested tier sets a pixel budget. Respect the API's edge and alignment limits.
  const pixels = Math.min(resolution ** 2, 8_294_400)
  const scale = Math.min(Math.sqrt(pixels / (width * height)), 3840 / Math.max(width, height))
  const aligned = (edge: number) => Math.floor(edge * scale / 16) * 16
  return `${aligned(width)}x${aligned(height)}`
}

export async function referenceBitmap(file: Blob) {
  const blob = await identifyImageBlob(file)
  if (blob && imageMimes.test(blob.type)) return blob
}

export async function readReference({ source, name }: ImageReference, signal: AbortSignal) {
  const blob = typeof source === 'string' ? await fetch(source, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' }).then((response) => {
    if (!response.ok) throw new Error('无法读取参考图「' + name + '」。')
    return response.blob()
  }, () => { throw new Error('无法读取参考图「' + name + '」。') }) : source.blob
  const bitmap = await referenceBitmap(blob)
  if (!bitmap) throw new Error('请选择可用的位图参考图，例如 PNG、JPEG 或 WebP。')
  return bitmap
}

export async function inlineReference(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)))
  }
  return { inlineData: { mimeType: blob.type, data: btoa(chunks.join('')) } }
}

export const taskHeaders = { 'X-Canvas-Task': '1' }
export type TaskState = {
  mode?: 'layers' | 'fixed' | 'variable'
  status: 'running' | 'saving' | 'recovering' | 'paused' | 'completed' | 'partial' | 'failed'
  pendingImages?: number
  remaining?: number
  plan?: { model: string; referenceLimit: number }
  issue: string
  images: { index: number; mime?: string; url?: string }[]
  calls?: RequestCall[]
}

export async function prepareImageTask(model: ImageModelOption, draft: ImageGenerationDraft, signal: AbortSignal,
  referenceLimit: number, taskId: string = crypto.randomUUID()) {
  const { channel, proxy } = channelModelRequest(model, '生图')
  const { url, gemini: nativeGemini } = channelEndpoint(channel)
  const key = channel.key.trim()
  if (!key) throw new Error('请填写并保存渠道 API Key。')
  const original = draft.prompt.trim()
  if (!original || !imageCounts.includes(draft.count)) throw new Error('请检查提示词和生成数量。')
  const hubsModel = promptHubsModelId(url, model.id)
  const promptHubsAsync = !!hubsModel
  const gemini = nativeGemini && !promptHubsAsync
  const banana3 = isNanoBanana3(model.id) || hubsModel === 'nano-banana-3'
  if (draft.resolution === '8K' && !banana3) throw new Error('8K 仅适用于 Nano Banana 3，请重新选择分辨率。')
  if (hubsModel?.startsWith('gemini-') && !['1K', '自动'].includes(draft.resolution)) {
    throw new Error('此 Gemini 模型只支持 1K 分辨率。')
  }
  const format = banana3 && (draft.outputFormat === 'PNG' || draft.outputFormat === 'JPEG') ? draft.outputFormat : undefined
  const explicit = (!promptHubsAsync || banana3) && /^\/(?:拆层|layers)(?:\s|$)/i.test(original)
  const layerRequest = /拆层|拆图层|拆(?:分|解).{0,32}(?:图层|元素|独立.{0,5}层)|(?:分解|分离|拆成|拆为|分成).{0,80}层|分层(?:导出|输出)|(?:decompose|split|separate).{0,60}layers/i
  const negative = /(?:不要|不用|无需|禁止|不做).{0,6}(?:拆|分层)|(?:do not|don't|without).{0,25}(?:split|layer|decompos)/i
  const layers = explicit || banana3 && layerRequest.test(original) && !negative.test(original)
  const prompt = explicit ? '将参考图拆成对齐的独立 PNG 图层，按从背景到前景的顺序返回。\n' + original.replace(/^\/\S+\s*/, '') : original
  const configured = channel.models.find(item => item.id === model.id)?.maxBatchSize
  const max = configured ?? (nativeGemini || banana3 ? 0 : 8)
  const maxBatch = Math.min(max, hubsModel ? promptHubsBatchLimit(hubsModel) : gemini ? 1 : 8)
  const mode = layers ? 'layers' : maxBatch ? 'fixed' : 'variable'
  const target = Number(draft.count)
  const references = await Promise.all(draft.references.map(ref => readReference(ref, signal)))
  const files = await Promise.all(references.map(async (blob, i) => {
    const name = draft.references[i].name
    return { ...(await inlineReference(blob)).inlineData, name: /\.[a-z0-9]+$/i.test(name) ? name : name + '.' + blob.type.split('/')[1] }
  }))
  let body
  if (hubsModel) {
    // Async image jobs, including edits, take JSON with inline data URLs on the same endpoint.
    url.pathname = '/v1/images/generations'
    const images = files.map(({ data, mimeType }) => 'data:' + mimeType + ';base64,' + data)
    const ratio = imageRatio(draft.ratio).label
    const common = {
      model: hubsModel, prompt, n: mode === 'fixed' ? Math.min(target, maxBatch) : 1,
      size: ratio === '自适应' ? 'auto' : ratio,
      resolution: draft.resolution === '自动' || hubsModel === 'gemini-2.5-flash-image' ? undefined : draft.resolution.toLowerCase(),
      ...(images.length === 1 ? { image: images[0] } : images.length ? { images } : {}),
    }
    if (hubsModel.startsWith('gpt-image')) {
      const quality = qualityLevels[imageQualityLevel(model, draft.detail)]
      const supportsQuality = hubsModel !== 'gpt-image-2-ext' && !hubsModel.endsWith('-稳定')
      body = { ...common, ...(supportsQuality ? { quality } : {}),
        ...(supportsImageComplexity(model) ? { complexity: complexityLevels[imageComplexityLevel(draft.complexity)] } : {}) }
    } else {
      const level = nativeGemini ? imageThinkingLevel(model, draft.thinkingLevel) : imageQualityLevel(model, draft.detail)
      body = { ...common,
        ...(hubsModel.startsWith('nano-banana-') ? { thinking_level: imageThinkingLevels[level ?? '']?.toLowerCase() } : {}),
        ...(format ? { output_format: format.toLowerCase() } : {}),
        ...(layers ? { layer: true } : {}),
      }
    }
  } else if (gemini) {
    const id = geminiModelId(model.id)
    url.pathname += '/models/' + id + ':generateContent'
    const flash25 = id.startsWith('gemini-2.5-flash-image')
    if (flash25 && !['1K', '自动'].includes(draft.resolution)) throw new Error('此 Gemini 模型只支持 1K 分辨率。')
    const ratio = imageRatio(draft.ratio).label
    const thinkingOptions = imageThinkingOptions(model)
    const thinkingLevel = thinkingOptions.length > 1 ? imageThinkingLevels[imageThinkingLevel(model, draft.thinkingLevel) ?? ''] : undefined
    body = {
      contents: [{ parts: [{ text: prompt }, ...files.map(({ data, mimeType }) => ({ inlineData: { data, mimeType } }))] }],
      generationConfig: {
        responseModalities: flash25 ? ['TEXT', 'IMAGE'] : ['IMAGE'],
        imageConfig: { aspectRatio: ratio === '自适应' ? undefined : ratio, imageSize: flash25 || draft.resolution === '自动' ? undefined : draft.resolution },
        responseFormat: format ? { image: { mimeType: 'IMAGE_' + format } } : undefined,
        thinkingConfig: thinkingLevel ? { thinkingLevel } : undefined,
      },
    }
  } else {
    url.pathname += files.length ? '/images/edits' : '/images/generations'
    const quality = qualityLevels[imageQualityLevel(model, draft.detail)]
    body = { model: model.id, prompt, size: openAiSize(draft, model.id), quality,
      ...(format ? { output_format: format.toLowerCase() } : {}),
      ...(supportsImageComplexity(model) ? { complexity: complexityLevels[imageComplexityLevel(draft.complexity)] } : {}) }
  }
  // Probe before sending credentials. Static local builds can use the standalone task service.
  const origins = [...(proxy.enabled ? [proxyOrigin(proxy.address)] : []), window.location.origin]
  let endpoint = ''
  let unavailable = false
  let unpaired = false
  for (const origin of new Set(origins)) {
    const address = origin + '/api/image-tasks'
    try {
      // Do not send a new job to a legacy service without protected downloads.
      if (endpoint || (promptHubsAsync && proxy.enabled)) proxyOrigin(origin)
      const response = await canvasRequest(address, { headers: taskHeaders, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) })
      if (response.status === 401) unpaired = true
      if (response.status === 503) unavailable = true
      if (!response.ok) continue
      const service = await response.json()
      if (service.sessionRequired !== true || service.imageTasks !== true || service.singleExecutor !== true || service.durableResults !== true || service.publicImageDownloads !== true) continue
      if (hubsModel && (service.taskRecovery !== true || service.promptHubsAsync !== true ||
          !Array.isArray(service.promptHubsModels) || !service.promptHubsModels.includes(hubsModel))) continue
      if (service.detectsImageFormats === true) { endpoint = address; break }
      endpoint ||= address
    } catch { signal.throwIfAborted() }
  }
  if (!endpoint && unpaired) throw new Error(pairingHint)
  if (!endpoint && unavailable) throw new Error('生图后台暂不可用。请检查启动终端中的端口或旧代理提示，画布仍可编辑。')
  if (!endpoint && promptHubsAsync) throw new Error('未连接到支持卡藏异步生图的任务服务，请更新并重启本地代理或画布服务。')
  if (!endpoint) throw new Error('无法连接新版生图任务服务，请停止旧代理并重新启动画布或本地代理。')
  return { endpoint, references, asyncModel: hubsModel, spec: { id: taskId, url: url.href, key, gemini, body, promptHubsAsync,
    referenceLimit, hasReferences: !!files.length, references: gemini || promptHubsAsync ? [] : files,
    mode, maxBatch: Math.max(1, maxBatch), target } }
}

export async function taskImage(endpoint: string, id: string, item: TaskState['images'][number], signal: AbortSignal) {
  // Never fetch a provider URL in the browser. Only accept a local task file.
  if (item.url && !item.mime) return undefined
  const response = await canvasRequest(endpoint + '/' + id + '/' + item.index, { headers: taskHeaders, signal })
  if (!response.ok) throw new Error('读取任务图片失败')
  return identifyImageBlob(await response.blob())
}
