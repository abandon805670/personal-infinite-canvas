import { inlineReference, readReference } from './imageGeneration'
import type { TextGenerationDraft } from './projects'
import { serviceRequest } from './serviceRequests'
import { channelEndpoint, geminiModelId } from './settings/channelRequests'
import { channelModelRequest } from './settings/imageModels'
import type { ChannelModelOption } from './settings/imageModels'
import { recordParameters, recordTextCall } from './requestLog'

type TextPart = { text?: string; thought?: boolean }
interface TextResponse {
  choices?: { message?: { content?: string | TextPart[]; refusal?: string } }[]
  candidates?: { content?: { parts?: TextPart[] } }[]
}

export async function generateText(model: ChannelModelOption, draft: TextGenerationDraft, signal: AbortSignal, logId: string) {
  const { channel, proxy } = channelModelRequest(model, '文本')
  const { url, gemini } = channelEndpoint(channel)
  const key = channel.key.trim()
  if (!key) throw new Error('请在「设置 → 渠道」填写并保存此渠道的 API Key。')
  const timeout = AbortSignal.timeout(300_000)
  const requestSignal = AbortSignal.any([signal, timeout])
  let startedAt: number | undefined
  let http: number | undefined
  let result: TextResponse | null = null
  try {
    const images = await Promise.all(draft.references.map(async (reference) =>
      (await inlineReference(await readReference(reference, requestSignal))).inlineData))
    const headers = new Headers({ Accept: 'application/json', 'Content-Type': 'application/json' })
    headers.set(gemini ? 'x-goog-api-key' : 'Authorization', gemini ? key : 'Bearer ' + key)
    let body
    if (gemini) {
      url.pathname += '/models/' + geminiModelId(model.id) + ':generateContent'
      body = { contents: [{ role: 'user', parts: [{ text: draft.prompt }, ...images.map((inlineData) => ({ inlineData }))] }] }
    } else {
      url.pathname += '/chat/completions'
      const content = images.length ? [{ type: 'text', text: draft.prompt }, ...images.map(({ mimeType, data }) => ({
        type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` },
      }))] : draft.prompt
      body = { model: model.id, messages: [{ role: 'user', content }] }
    }
    recordParameters(logId, body, key, proxy.enabled ? '本地代理' : '直接连接')
    const request = await serviceRequest(proxy, requestSignal, gemini ? undefined : 'text-generation')
    startedAt = Date.now()
    const response = await request(url, { method: 'POST', headers, body: JSON.stringify(body) })
    http = response.status
    result = await response.json().catch(() => null)
    if (!response.ok) throw new Error(`文本生成失败（HTTP ${response.status}），请检查渠道设置或重试。`)
    const message = result?.choices?.[0]?.message
    const content = gemini ? result?.candidates?.[0]?.content?.parts : message?.content ?? message?.refusal
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.filter((part) => !part?.thought && typeof part?.text === 'string').map((part) => part.text).join('') : ''
    if (!text.trim()) throw new Error('模型没有返回文本，请调整提示词或重试。')
    recordTextCall(logId, startedAt, http)
    return text
  } catch (error) {
    if (startedAt !== undefined) recordTextCall(logId, startedAt, http, error, result, key)
    signal.throwIfAborted()
    if (timeout.aborted) throw new Error('文本生成超时，请重试。')
    if (error instanceof TypeError) throw new Error('无法连接文本模型，请检查渠道地址和本地代理设置。')
    throw error
  }
}
