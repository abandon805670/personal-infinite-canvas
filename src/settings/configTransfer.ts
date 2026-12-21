import { proxyOrigin, proxyStorageKey } from '../serviceRequests'
import type { ProxyState } from '../serviceRequests'
import { channelStorageKey, isChannelConfig, readChannels } from './channelStorage'
import type { ChannelConfig } from './channelStorage'
import { isDavConfig } from './davStorage'
import { audioFormats, audioVoices, defaultPreferences, imageCounts, imageResolutions, referenceConcurrencyOptions, validAudioRate, videoResolutions } from './preferencesData'
import type { PreferencesState } from './preferencesData'

const format = 'infinite-canvas-config'
export const configExportFilename = `${format}.json`
const version = 1
const preferenceDefaults = defaultPreferences()
const preferenceKeys = Object.keys(preferenceDefaults) as (keyof PreferencesState)[]

interface ConfigValues {
  preferences: PreferencesState
  channels: ChannelConfig[]
  proxy: ProxyState
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function copyChannel(channel: ChannelConfig, includeCredentials: boolean): ChannelConfig {
  const { id, name, protocol, address, key, enabled, models } = channel
  return {
    id, name, protocol, address, enabled,
    models: models.map(({ id, name, capability, catalogName, capabilityOverride, maxBatchSize, price }) =>
      ({ id, name, capability, catalogName, capabilityOverride, maxBatchSize, price })),
    ...(includeCredentials && key ? { key } : {}),
  }
}

export function serializeConfig({ preferences, channels, proxy }: ConfigValues, includeCredentials: boolean) {
  if (!channels.every(isChannelConfig)) throw new Error('请先检查渠道地址、名称和价格，再导出配置。')
  return JSON.stringify({
    format, version,
    preferences: Object.fromEntries(preferenceKeys.map(key => [key, preferences[key] ?? preferenceDefaults[key]])),
    channels: channels.map(channel => copyChannel(channel, includeCredentials)),
    proxy: { enabled: proxy.enabled, address: proxy.address },
    webdav: { address: '', username: '' }, // Keep older readers compatible without exporting account data.
  }, null, 2) + '\n'
}

function uniqueIds(items: { id: string }[]) {
  return new Set(items.map(({ id }) => id)).size === items.length
}

export function parseConfig(raw: string): ConfigValues {
  let value: unknown
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法读取配置，文件必须是有效的 JSON。')
  }

  if (!record(value) || value.format !== format) throw new Error('请选择由无限画布导出的配置文件。')
  if (value.version !== version) throw new Error('此版本的配置文件暂不支持导入。')

  const { preferences, channels, proxy, webdav } = value
  if (!record(preferences) || !preferenceKeys.every(key => typeof preferences[key] === 'string') ||
      typeof preferences.rate !== 'string' || !validAudioRate(preferences.rate)) {
    throw new Error('请检查配置中的偏好设置和语速（0.25 至 4 倍）。')
  }
  const choices = { images: imageCounts, concurrency: referenceConcurrencyOptions, imageSize: imageResolutions,
    videoSize: videoResolutions, voice: audioVoices, audioFormat: audioFormats }
  for (const [key, options] of Object.entries(choices)) {
    if (!options.some(option => option === preferences[key])) throw new Error('配置中有不支持的偏好选项：' + key)
  }
  if (!Array.isArray(channels) || !channels.every(isChannelConfig) || !uniqueIds(channels) ||
      !channels.every(channel => uniqueIds(channel.models))) {
    throw new Error('请检查渠道名称、HTTP 或 HTTPS 地址和模型价格。地址不能带账号、密码或查询参数，价格不能为负数。')
  }
  if (!record(proxy) || typeof proxy.enabled !== 'boolean' || typeof proxy.address !== 'string' || !proxy.address.trim()) {
    throw new Error('配置中的本地代理格式有误。')
  }
  if (webdav !== undefined && !isDavConfig(webdav)) throw new Error('配置中的 WebDAV 设置格式有误。')

  return {
    preferences: Object.fromEntries(preferenceKeys.map(key => [key, preferences[key]])) as PreferencesState,
    channels: channels.map(channel => copyChannel(channel, true)),
    proxy: { enabled: proxy.enabled, address: proxyOrigin(proxy.address) },
  }
}

export function hasCredentials(config: ConfigValues) {
  return config.channels.some(({ key }) => !!key)
}

export async function importConfig(config: ConfigValues, includeCredentials: boolean,
  savePreferences: (preferences: PreferencesState) => Promise<void>) {
  const currentChannels = new Map(readChannels().map(channel => [channel.id, channel]))
  const channels = config.channels.map(channel => {
    const current = currentChannels.get(channel.id)
    const sameEndpoint = current?.address.trim() === channel.address.trim() && current.protocol === channel.protocol
    const key = (includeCredentials && channel.key) || (sameEndpoint ? current.key : '')
    return { ...channel, key }
  })
  const writes = [
    [channelStorageKey, JSON.stringify(channels)],
    [proxyStorageKey, JSON.stringify(config.proxy)],
  ] as const
  const previous = writes.map(([key]) => localStorage.getItem(key))
  let written = 0

  try {
    for (const [key, value] of writes) {
      localStorage.setItem(key, value)
      written++
    }
    await savePreferences(config.preferences)
  } catch (error) {
    try {
      for (let index = written - 1; index >= 0; index--) {
        const [key, value] = writes[index]
        // A different tab may have saved newer settings while preferences were being written.
        if (localStorage.getItem(key) !== value) continue
        const original = previous[index]
        if (original === null) localStorage.removeItem(key)
        else localStorage.setItem(key, original)
      }
    } catch {
      throw new Error('导入失败，部分本机设置无法恢复。请检查浏览器存储。')
    }
    throw error
  }
}
