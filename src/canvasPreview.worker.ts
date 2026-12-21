import { canPreview } from './canvasPreview'
import type { PreviewWork } from './canvasPreview'

// Run only on released previews. Browsers may ignore the requested format
// or encode quality 1 with loss, so compare the actual decoded pixels.
async function compact(blob: Blob, context: OffscreenCanvasRenderingContext2D) {
  const { canvas } = context
  const { width, height } = canvas
  const before = context.getImageData(0, 0, width, height).data
  for (let i = 3; i < before.length; i += 4) if (before[i] !== 255) return null
  const candidate = await canvas.convertToBlob({ type: 'image/webp', quality: 1 })
  if (candidate.type !== 'image/webp' || candidate.size >= blob.size) return null
  const decoded = await createImageBitmap(candidate)
  try {
    if (decoded.width !== width || decoded.height !== height) return null
    context.clearRect(0, 0, width, height)
    context.drawImage(decoded, 0, 0)
    const after = context.getImageData(0, 0, width, height).data
    for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return null
    return candidate
  } finally {
    decoded.close()
  }
}

self.onmessage = async ({ data }: MessageEvent<PreviewWork>) => {
  const { blob } = data
  let bitmap: ImageBitmap | undefined
  try {
    const compressing = 'compact' in data
    if (!compressing && !await canPreview(blob)) return self.postMessage(null)
    bitmap = compressing ? await createImageBitmap(blob) : await createImageBitmap(blob,
      { resizeWidth: data.width, resizeHeight: data.height, resizeQuality: 'high' })
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d', { willReadFrequently: compressing })
    if (!context) return self.postMessage(null)
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    bitmap = undefined
    self.postMessage(compressing ? await compact(blob, context) : await canvas.convertToBlob({ type: 'image/png' }))
  } catch {
    self.postMessage(null)
  } finally {
    bitmap?.close()
  }
}
