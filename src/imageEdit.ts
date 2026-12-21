import { readOriginalImage } from './imageDownload'
import type { ImageSource } from './projects'

export async function renderEditedPng(source: ImageSource, visibleImage: HTMLImageElement, signal: AbortSignal,
  draw: (context: CanvasRenderingContext2D, original: HTMLImageElement) => void | Promise<void>) {
  const output = document.createElement('canvas')
  let url: string | undefined
  try {
    let base = visibleImage
    const imageUrl = new URL(visibleImage.currentSrc || visibleImage.src, document.baseURI)
    // Remote display-only images must be decoded from a readable Blob before exporting pixels.
    if (imageUrl.protocol !== 'data:' && imageUrl.origin !== window.location.origin) {
      const original = await readOriginalImage(source, signal).catch(() => { throw new Error('无法读取远程原图。') })
      signal.throwIfAborted()
      base = new Image()
      url = URL.createObjectURL(original)
      base.src = url
    }
    await base.decode().catch(() => { throw new Error('无法解码原图。') })
    signal.throwIfAborted()
    output.width = base.naturalWidth
    output.height = base.naturalHeight
    const context = output.getContext('2d')
    if (!context) throw new Error('无法合成图片。')
    await draw(context, base)
    signal.throwIfAborted()
    const blob = await new Promise<Blob>((resolve, reject) => output.toBlob((png) =>
      png ? resolve(png) : reject(new Error('无法导出图片。')), 'image/png'))
    return { blob, size: { width: output.width, height: output.height } }
  } finally {
    if (url) URL.revokeObjectURL(url)
    output.width = output.height = 0
  }
}

export async function drawGaussianBlur(context: CanvasRenderingContext2D, image: HTMLImageElement, radius: number) {
  if (!radius) {
    context.drawImage(image, 0, 0)
    return
  }

  // Extend the outermost pixels before blurring. Transparent padding would fade all four edges.
  const pad = Math.ceil(radius * 4)
  const { width: w, height: h } = context.canvas
  const padded = document.createElement('canvas')
  padded.width = w + 2 * pad
  padded.height = h + 2 * pad
  try {
    const brush = padded.getContext('2d')
    if (!brush) throw new Error('无法创建模糊预览。')
    brush.imageSmoothingEnabled = false
    const slices = (size: number) => [[0, 1, 0, pad], [0, size, pad, size], [size - 1, 1, pad + size, pad]]
    for (const [x, sw, dx, dw] of slices(w)) {
      for (const [y, sh, dy, dh] of slices(h)) {
        brush.drawImage(image, x, y, sw, sh, dx, dy, dw, dh)
      }
    }
    if (typeof context.filter === 'string') {
      context.save()
      try {
        context.filter = 'blur(' + radius + 'px)'
        context.drawImage(padded, -pad, -pad)
      } finally { context.restore() }
    } else {
      await drawSvgBlur(context, padded, radius, pad)
    }
  } finally { padded.width = padded.height = 0 }
}

async function drawSvgBlur(context: CanvasRenderingContext2D, padded: HTMLCanvasElement, radius: number, pad: number) {
  const { width, height } = padded
  const pixels = padded.toDataURL('image/png')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + width + '" height="' + height + '">' +
    '<filter id="blur" filterUnits="userSpaceOnUse" x="0" y="0" width="' + width + '" height="' + height + '" color-interpolation-filters="sRGB">' +
    '<feGaussianBlur stdDeviation="' + radius + '" edgeMode="duplicate"/></filter>' +
    '<image width="' + width + '" height="' + height + '" xlink:href="' + pixels + '" filter="url(#blur)"/></svg>'
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const filtered = new Image()
    filtered.src = url
    await filtered.decode()
    context.drawImage(filtered, -pad, -pad)
  } finally {
    URL.revokeObjectURL(url)
  }
}
