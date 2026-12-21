import { useSyncExternalStore } from 'react'
import { readProxySettings } from '../serviceRequests'
import type { ProxyState } from '../serviceRequests'
import { channelEndpoint } from './channelRequests'
import { capabilities } from './channelData'
import type { Capability, Channel } from './channelData'
import type { Choice } from './controls'

export interface ChannelModelOption {
  key: string
  id: string
  name: string
  channelId: string
  channelName: string
  protocol: string
  nativeGemini: boolean
  price?: string
  capability: Capability
}

export type ImageModelOption = ChannelModelOption

export function imageThinkingOptions(model?: ImageModelOption): readonly string[] {
  if (!model?.nativeGemini) return []
  const id = model.id.replace(/^(?:models|google)\//, '')
  if (/^gemini-[12](?:[.-]|$)/.test(id)) return []
  if (/^gemini-3-pro-image(?:[.-]|$)/.test(id)) return ['高']
  if (/^gemini-3\.1-flash(?:-lite)?-image(?:[.-]|$)/.test(id)) return ['低', '高']
  return ['低', '中', '高']
}

export function imageThinkingLevel(model?: ImageModelOption, requested?: string) {
  const options = imageThinkingOptions(model)
  return options.find(level => level === requested) ?? options.find(level => level === '中') ?? options[0]
}

export function supportsImageComplexity(model?: ImageModelOption) {
  const id = model?.id.replace(/^(?:models|google|openai)\//, '')
  return Boolean(model && !model.nativeGemini &&
    (id === 'gpt-image-2.6-sunburst' || id === 'gpt-image-2.6-sunburst1k2k4k' || id === 'gpt-image-2.6-flare'))
}

const basicQuality = ['低', '中', '高'] as const
const gptQuality = ['自动', '低', '标准', '高'] as const
const extendedGptQuality = [...gptQuality, '超高', '极致'] as const

export function imageQualityOptions(model?: ImageModelOption): readonly string[] {
  if (!model || model.nativeGemini) return basicQuality
  const id = model.id.replace(/^(?:models|google|openai)\//, '')
  if (id === 'gpt-image-2' || id === 'gpt-image2' || id === 'gpt-image2-1k2k4k') return gptQuality
  if (supportsImageComplexity(model) || id === 'gpt-image-2.5-sunburst' || id === 'gpt-image-2.5-sunburst1k2k4k' || id === 'gpt-image-2.5-flare') {
    return extendedGptQuality
  }
  return basicQuality
}

export function imageQualityLevel(model?: ImageModelOption, requested?: string) {
  const options = imageQualityOptions(model)
  // Old GPT drafts and other channels use 中 for the same medium quality.
  if (requested === '中' || requested === '标准') return options.includes('标准') ? '标准' : '中'
  return requested && options.includes(requested) ? requested : options[0]
}

export const imageComplexityOptions = ['低', '中', '高'] as const

export function imageComplexityLevel(requested?: string) {
  return imageComplexityOptions.find(level => level === requested) ?? '高'
}

export function channelModelOptions(channels: readonly Channel[]): ChannelModelOption[] {
  return channels.flatMap((channel) => {
    if (!channel.enabled) return []
    let nativeGemini = channel.protocol === 'Gemini'
    if (nativeGemini && URL.canParse(channel.address.trim())) {
      try { nativeGemini = channelEndpoint(channel).gemini } catch { /* Invalid addresses are reported at request time. */ }
    }
    return channel.models.map((model) => ({
      key: JSON.stringify([channel.id, model.id]),
      id: model.id,
      name: model.name || model.id,
      channelId: channel.id,
      channelName: channel.name,
      protocol: channel.protocol,
      nativeGemini,
      price: model.price,
      capability: model.capability,
    }))
  })
}

export function modelChoices(models: readonly ChannelModelOption[]): Choice[] {
  return models.map(({ key, name, channelName }) => ({ value: key, label: name, badge: channelName, icon: 'sparkle' }))
}

let configuredChannels: readonly Channel[] = []
const options: Record<Capability, ChannelModelOption[]> = { 生图: [], 视频: [], 文本: [], 音频: [] }
let configuredProxy: ProxyState | undefined
const subscribers = new Set<() => void>()

export function publishChannelModels(channels: readonly Channel[], proxy: ProxyState) {
  configuredChannels = channels
  configuredProxy = proxy
  const models = channelModelOptions(channels)
  for (const capability of capabilities) options[capability] = models.filter((model) => model.capability === capability)
  subscribers.forEach((notify) => notify())
}

export function channelModelRequest(model: ChannelModelOption, capability: Capability) {
  const channel = configuredChannels.find(({ id, enabled, models }) =>
    id === model.channelId && enabled && models.some((item) => item.id === model.id && item.capability === capability))
  if (!channel) throw new Error(`这个${capability}模型已停用，请重新选择。`)
  return { channel, proxy: configuredProxy ?? readProxySettings() }
}

function subscribe(notify: () => void) {
  subscribers.add(notify)
  return () => { subscribers.delete(notify) }
}

export function useImageModels() {
  return useChannelModels('生图')
}

export function useChannelModels(capability: Capability) {
  return useSyncExternalStore(subscribe, () => options[capability])
}

export function preferredChannelModel(capability: Capability, key: string) {
  return options[capability].find((model) => model.key === key)
}
