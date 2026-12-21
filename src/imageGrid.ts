import { readOriginalImage } from './imageDownload'
import type { ImageSize, ImageSource } from './projects'
import { clamp } from './ui'

export interface ImageGridSize {
  rows: number
  columns: number
}

export interface ImageGridEdges {
  rows: number[]
  columns: number[]
}

export function equalGridEdges({ rows, columns }: ImageGridSize): ImageGridEdges {
  const divide = (count: number) => Array.from({ length: count + 1 }, (_, index) => index / count)
  return { rows: divide(rows), columns: divide(columns) }
}

function pixelEdges(edges: number[], length: number) {
  const pixels = [0]
  const last = edges.length - 1
  for (let index = 1; index < last; index++) {
    pixels.push(clamp(Math.round(edges[index] * length), pixels[index - 1] + 1, length - (last - index)))
  }
  return [...pixels, length]
}

export interface ImageGridTile {
  row: number
  column: number
  size: ImageSize
  blob: Blob
}

export async function cropImageGrid(source: ImageSource, size: ImageGridSize,
  selected: ReadonlySet<number>, signal: AbortSignal, edges = equalGridEdges(size)) {
  const { rows, columns } = size
  const original = await readOriginalImage(source, signal).catch(() => {
    signal.throwIfAborted()
    throw new Error('无法读取原图，请重试或上传原图后切分。')
  })
  const url = URL.createObjectURL(original)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error('无法解码原图，请尝试其他图片。') })
    signal.throwIfAborted()
    const { naturalWidth, naturalHeight } = image
    if (columns > naturalWidth || rows > naturalHeight) throw new Error('原图尺寸太小，请减少切分行列。')
    // Round each shared edge once so neighboring crops cover the original pixel for pixel.
    const xEdges = pixelEdges(edges.columns, naturalWidth)
    const yEdges = pixelEdges(edges.rows, naturalHeight)

    const crop = document.createElement('canvas')
    const context = crop.getContext('2d')
    if (!context) throw new Error('当前浏览器无法切分图片。')
    const tiles: ImageGridTile[] = []
    try {
      for (let index = 0; index < rows * columns; index++) {
        if (!selected.has(index)) continue
        signal.throwIfAborted()
        const row = Math.floor(index / columns)
        const column = index % columns
        const x = xEdges[column]
        const y = yEdges[row]
        const width = xEdges[column + 1] - x
        const height = yEdges[row + 1] - y
        crop.width = width
        crop.height = height
        context.drawImage(image, x, y, width, height, 0, 0, width, height)
        const blob = await new Promise<Blob>((resolve, reject) => {
          crop.toBlob((png) => {
            if (png) resolve(png)
            else reject(new Error('无法保存切分图片，请重试。'))
          }, 'image/png')
        })
        tiles.push({ row, column, size: { width, height }, blob })
      }
      signal.throwIfAborted()
      return tiles
    } finally {
      crop.width = crop.height = 0
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
