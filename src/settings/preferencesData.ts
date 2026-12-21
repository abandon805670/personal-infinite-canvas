import { defaultImageRatio } from '../imageCardGeometry'
import type { ImageGenerationDraft, ImageGenerationSettings } from '../projects'
import { imageQualityLevel } from './imageModels'
import type { ImageModelOption } from './imageModels'

export const audioVoices = ['Alloy', 'Echo', 'Fable', 'Onyx', 'Nova', 'Shimmer']
export const audioFormats = ['MP3', 'WAV', 'AAC', 'FLAC', 'OPUS']
export function validAudioRate(value: string) {
  return /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) && Number(value) >= 0.25 && Number(value) <= 4
}
export const imageCounts = ['1', '2', '4', '6', '8']
export const imageResolutions = ['自动', '1K', '2K', '4K']
export const videoResolutions = ['480p', '720p', '1080p', '4K']
export const referenceConcurrencyOptions = ['1', '2', '4', '6', '8', '10', '12', '16']
export const modelPreferenceKeys = { 生图: 'imageModel', 视频: 'videoModel', 文本: 'textModel', 音频: 'audioModel' } as const

export function defaultPreferences() {
  return {
    imageModel: '', videoModel: '', textModel: '', audioModel: '',
    images: '1', concurrency: '10', imageSize: '自动', videoSize: '720p',
    voice: 'Alloy', audioFormat: 'MP3', rate: '1',
  }
}

export type PreferencesState = ReturnType<typeof defaultPreferences>

export function imageDraftDefaults(preferences: PreferencesState, model?: ImageModelOption): ImageGenerationDraft {
  return {
    prompt: '', model: model?.id ?? '', modelChannelId: model?.channelId,
    ratio: defaultImageRatio, resolution: preferences.imageSize, detail: model ? imageQualityLevel(model) : '自动',
    count: preferences.images, references: [],
  }
}

export function newImageCardSettings(previous: ImageGenerationSettings, models: readonly ImageModelOption[]) {
  const first = models[0]
  if (previous.model || !first) return previous
  return { ...previous, model: first.id, modelChannelId: first.channelId, modelName: first.name }
}
