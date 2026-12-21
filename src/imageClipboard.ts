import { readOriginalImage } from './imageDownload'
import type { ImageSource } from './projects'

async function clipboardPng(source: ImageSource): Promise<Blob> {
  const original = await readOriginalImage(source)
  if (original.type === 'image/png') return original

  const url = URL.createObjectURL(original)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法转换原图')
    context.drawImage(image, 0, 0)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('无法转换原图'))
      }, 'image/png')
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function copyOriginalImage(source: ImageSource) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前浏览器不支持复制图片')
  }

  try {
    // Begin the write during the user gesture, while the original is still being read.
    const png = clipboardPng(source)
    await Promise.all([png, navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])])
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error('无法写入剪贴板，请检查浏览器权限')
    }
    throw new Error('无法复制原图')
  }
}
