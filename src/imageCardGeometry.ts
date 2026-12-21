import { activeImageBatch, imageBatchMainIndex } from './projects'
import type { ImageNode, ImageSize } from './projects'

export const defaultImageRatio = '1:1'
export const imageRatioOptions = ['自适应', defaultImageRatio, '4:3', '3:4', '5:4', '4:5', '3:2', '2:3', '16:9', '9:16', '21:9'] as const

export const shortCardEdge = 100
export const imageCardLabelHeight = 15
export const imageCardLabelGap = 4
export const imageCardBodyOffsetY = (imageCardLabelHeight + imageCardLabelGap) / 2

export type ImageCardSize = ImageSize

export type ImageCardLayout = ImageNode & ImageCardSize

export function imageRatio(value?: string) {
  const label = imageRatioOptions.find((option) => option === value) ?? defaultImageRatio
  const [width, height] = label === '自适应' ? [1, 1] : label.split(':').map(Number)
  return { label, width, height }
}

export function imageCardDimensions(ratio?: string, sourceSize?: ImageSize): ImageCardSize {
  const { width, height } = sourceSize ?? imageRatio(ratio)
  const shortRatioEdge = Math.min(width, height)
  return {
    width: shortCardEdge * width / shortRatioEdge,
    height: shortCardEdge * height / shortRatioEdge,
  }
}

export function imageNodeDimensions(node: ImageNode): ImageCardSize {
  const batch = activeImageBatch(node)
  const size = batch?.sizes?.[imageBatchMainIndex(batch)] ?? node.uploadedSize
  return imageCardDimensions(batch?.ratio ?? node.generation?.ratio, size)
}
