import type { ImageSource } from './projects'

export type AssetCategory = 'all' | 'image' | 'prompt'
export type AssetLibraryTab = { active: boolean; category: AssetCategory }

type ImageAsset<Source = ImageSource> = {
  type: 'image'
  name: string
  source: Source
  dimensions?: string
  ratio?: number
  cat?: string
  tags?: string[]
}
type PromptAsset = {
  type: 'prompt'
  name: string
  content: string
  group?: string
  tags?: string[]
}
export type AssetPreview = ImageAsset | PromptAsset
type AssetMetadata = { id: string; project: string; time: string }
type SavedAssetMetadata = { id: string; project: string; savedAt: number }

export type SavedImageAsset<Source = ImageSource> = ImageAsset<Source> & SavedAssetMetadata
export type SavedPromptAsset = PromptAsset & SavedAssetMetadata & { projectId: string; nodeId: string }
export type LibraryAsset = AssetPreview & AssetMetadata
export type AssetCollection = readonly LibraryAsset[]

export type ImageAssetStatus = 'saving' | 'saved' | 'failed'

const assetDateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })

export function collectAssets(images: readonly SavedImageAsset[], prompts: readonly SavedPromptAsset[]): AssetCollection {
  const today = new Date().toDateString()
  function newestFirst<T extends SavedAssetMetadata>(assets: readonly T[]) {
    return [...assets].sort((left, right) => right.savedAt - left.savedAt).map((asset) => ({
      ...asset, time: new Date(asset.savedAt).toDateString() === today ? '今天' : assetDateFormat.format(asset.savedAt),
    }))
  }
  return [...newestFirst(images), ...newestFirst(prompts)]
}
