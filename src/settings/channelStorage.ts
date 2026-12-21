import { serviceAddress, validModelPrice } from './serviceAddress'
import { capabilities, protocols, restoreGrokCatalogDefaults } from './channelData'
import type { Channel, ChannelModel } from './channelData'

export const channelStorageKey = 'infinite-canvas.channels'
export type ChannelChange = (channels: Channel[]) => Channel[]
export type ChannelConfig = Omit<Channel, 'key'> & { key?: string }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function isModel(value: unknown): value is ChannelModel {
  return record(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    (value.catalogName === undefined || typeof value.catalogName === 'string') &&
    (value.capabilityOverride === undefined || typeof value.capabilityOverride === 'boolean') &&
    capabilities.some((capability) => capability === value.capability) &&
    (value.maxBatchSize === undefined || (typeof value.maxBatchSize === 'number' && Number.isInteger(value.maxBatchSize) && value.maxBatchSize >= 0 && value.maxBatchSize <= 8)) &&
    (value.price === undefined || typeof value.price === 'string')
}

function hasChannelShape(value: unknown): value is ChannelConfig {
  return record(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    protocols.some(protocol => protocol === value.protocol) && typeof value.address === 'string' && (value.key === undefined || typeof value.key === 'string') &&
    typeof value.enabled === 'boolean' && Array.isArray(value.models) && value.models.every(isModel)
}

// Keep existing settings editable if an older version accepted an invalid address.
export function isChannelConfig(value: unknown): value is ChannelConfig {
  return hasChannelShape(value) && !!value.id.trim() && !!value.name.trim() && !!serviceAddress(value.address) &&
    value.models.every(model => !!model.id.trim() && validModelPrice(model.price))
}

export function readChannels(): Channel[] {
  let saved: unknown
  try {
    saved = JSON.parse(window.localStorage.getItem(channelStorageKey) ?? '[]')
  } catch {
    throw new Error('无法读取浏览器里的渠道配置。')
  }
  if (!Array.isArray(saved) || !saved.every((channel): channel is Channel => hasChannelShape(channel) && channel.key !== undefined)) {
    throw new Error('浏览器里的渠道配置格式无法读取。')
  }
  return saved.map(channel => ({ ...channel, models: channel.models.map(model => {
    const { script: _unused, ...fields } = model as ChannelModel & { script?: unknown }
    return restoreGrokCatalogDefaults(fields)
  }) }))
}

export function saveChannelChange(change: ChannelChange) {
  const channels = change(readChannels())
  try {
    window.localStorage.setItem(channelStorageKey, JSON.stringify(channels))
  } catch {
    throw new Error('渠道配置无法保存到浏览器，请检查站点存储是否可用。')
  }
  return channels
}
