export const capabilities = ['生图', '视频', '文本', '音频'] as const
export type Capability = (typeof capabilities)[number]

export interface ChannelModel {
  id: string
  name: string
  catalogName?: string
  capability: Capability
  capabilityOverride?: boolean
  maxBatchSize?: number
  price?: string
}

export interface Channel {
  id: string
  name: string
  protocol: string
  address: string
  key: string
  enabled: boolean
  models: ChannelModel[]
}

export const protocols = ['OpenAI', 'Gemini']
export const nanoBanana3ModelId = 'gemini-nano-banana-3'

export function isNanoBanana3(id?: string) {
  const normalized = id?.replace(/^(?:models|google|openai)\//, '')
  return normalized === nanoBanana3ModelId || normalized === 'nano-banana-3'
}

const openAiCatalog: ChannelModel[] = [
  { id: 'gpt-image-2', name: 'GPT Image 2', capability: '生图' },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', capability: '生图' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', capability: '生图' },
  { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', capability: '生图' },
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', capability: '生图' },
  { id: 'gpt-image-2.6', name: 'GPT Image 2.6', capability: '生图' },
  { id: 'gpt-image-2.5', name: 'GPT Image 2.5', capability: '生图' },
  { id: 'gpt-5', name: 'GPT-5', capability: '文本' },
  { id: 'sora-2', name: 'Sora 2', capability: '视频' },
  { id: 'gpt-4o-mini-tts', name: 'GPT-4o mini TTS', capability: '音频' },
]

const geminiCatalog: ChannelModel[] = [
  { id: 'gemini-3.1-flash-image-preview', name: 'Nano Banana 2（预览版）', capability: '生图' },
  { id: 'gemini-3.1-flash-image', name: 'Nano Banana 2', capability: '生图' },
  { id: 'gemini-nano-banana-2.1', name: 'Nano Banana 2.1', capability: '生图' },
  { id: nanoBanana3ModelId, name: 'Nano Banana 3', capability: '生图' },
  { id: 'gemini-3-pro-image-preview', name: 'Nano Banana Pro（预览版）', capability: '生图' },
  { id: 'gemini-3-pro-image', name: 'Nano Banana Pro', capability: '生图' },
  { id: 'veo-3.1-generate-preview', name: 'Veo 3.1', capability: '视频' },
  { id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro', capability: '文本' },
  { id: 'gemini-2.5-flash-image', name: 'Nano Banana', capability: '生图' },
  { id: 'gemini-2.5-flash-preview-tts', name: 'Gemini TTS', capability: '音频' },
]

const grokCatalog: ChannelModel[] = [
  { id: 'grok-imagine-image-quality', name: 'Grok Imagine Quality Mode', capability: '生图' },
  { id: 'grok-imagine-image-2.0', name: 'Grok Imagine Image 2.0', capability: '生图' },
  { id: 'grok-imagine-video-1.5', name: 'Grok Imagine Video 1.5', capability: '视频' },
]

const catalog = new Map([...openAiCatalog, ...geminiCatalog, ...grokCatalog].map(model => [model.id, model]))

export function findCatalogModel(id: string) {
  const stock = catalog.get(id.replace(/^(?:google|models)\/(?=gemini-)/, ''))
  return stock && stock.id !== id ? { ...stock, id } : stock
}

export function modelCatalogName(model: ChannelModel) {
  return findCatalogModel(model.id)?.name ?? model.catalogName ?? model.id
}

export function restoreGrokCatalogDefaults(model: ChannelModel): ChannelModel {
  const stock = grokCatalog.find(item => item.id === model.id)
  if (!stock) return model
  // Before these entries existed, discovery defaulted to text and manual entry to image.
  const oldCapability = model.capability === '文本' || (stock.capability === '视频' && model.capability === '生图')
  const capability = oldCapability && !model.capabilityOverride ? stock.capability : model.capability
  const oldName = model.catalogName !== stock.name &&
    (!model.name.trim() || model.name === model.id || model.name === model.catalogName)
  return { ...model, capability, catalogName: stock.name, name: oldName ? stock.name : model.name }
}

export function emptyChannel(): Channel {
  return { id: crypto.randomUUID(), name: '', protocol: 'OpenAI', address: '', key: '', enabled: true, models: [] }
}
