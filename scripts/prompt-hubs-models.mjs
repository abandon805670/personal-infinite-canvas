// Shared by the browser and the local task service. Only these two image families
// have adapters for the Prompt Hubs JSON generation endpoint.
export const promptHubsEndpoint = 'https://newapi.prompt-hubs.com/v1/images/generations'

const aliases = new Map([
  ['gpt-image-2', 'gpt-image2'],
  ['gpt-image-2.5-flare', 'gpt-image-2.5'],
  ['gemini-2.5-flash-image-preview', 'gemini-2.5-flash-image'],
  ['gemini-3-pro-image', 'nano-banana-pro'],
  ['gemini-3-pro-image-preview', 'nano-banana-pro'],
  ['gemini-3.1-flash-image', 'nano-banana-2'],
  ['gemini-3.1-flash-image-preview', 'nano-banana-2'],
  ['nano-banana2', 'nano-banana-2'],
  ['gemini-nano-banana-2.1', 'nano-banana-2.1'],
  ['gemini-nano-banana-3', 'nano-banana-3'],
])

const multiImage = new Set([
  'gpt-image-2-ext', 'gpt-image-2.5-稳定', 'gpt-image-2.6-稳定',
  'gpt-image-2.5-flare-official', 'gpt-image-2.5-sunburst-official',
])

export const promptHubsModels = [
  'gpt-image2', 'gpt-image-2.5', 'gpt-image-2.5-sunburst',
  'gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst',
  'gpt-image2-1k2k4k', 'gpt-image-2.5-1k2k4k', 'gpt-image-2.5-sunburst1k2k4k',
  'gpt-image-2.6-1k2k4k', 'gpt-image-2.6-sunburst1k2k4k', ...multiImage,
  'gemini-2.5-flash-image', 'gemini-3.1-flash-lite-image',
  'nano-banana-pro', 'nano-banana-2', 'nano-banana-2.1', 'nano-banana-3',
]

export function promptHubsModelId(url, id) {
  if (url.origin !== new URL(promptHubsEndpoint).origin || !['/v1', '/v1beta', '/v1beta/openai'].includes(url.pathname)) return
  const name = id.replace(/^(?:models|google|openai)\//, '')
  const model = aliases.get(name) ?? name
  if (promptHubsModels.includes(model)) return model
}

export function promptHubsBatchLimit(model) {
  return multiImage.has(model) ? 4 : 1
}
