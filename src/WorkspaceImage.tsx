import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps } from 'react'
import { identifyImageBlob } from '../scripts/image-mime.mjs'
import type { ImageSize, ImageSource, LocalImage } from './projects'

export function uniqueId() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
}

export function localImage(blob: Blob): LocalImage {
  return { id: uniqueId(), blob }
}

export async function readImageSize(source: Blob | string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const local = typeof source !== 'string'
  const url = local ? URL.createObjectURL(source) : source
  const image = new Image()
  const abort = () => image.removeAttribute('src')
  signal?.addEventListener('abort', abort, { once: true })
  try {
    image.referrerPolicy = 'no-referrer'
    image.src = url
    await image.decode()
    signal?.throwIfAborted()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('无法读取图片尺寸。')
    return { width: image.naturalWidth, height: image.naturalHeight }
  } finally {
    signal?.removeEventListener('abort', abort)
    if (local) URL.revokeObjectURL(url)
  }
}

// Only for task results being recovered or delivered. Never decode the entire asset library.
export async function isUsableTaskImage(blob: Blob, signal?: AbortSignal, onSize?: (size: ImageSize) => void) {
  try {
    // Keep downloadable originals for formats without a reliable browser decoder.
    if (/^image\/(tiff|heic|heif)$/.test(blob.type)) {
      return (await identifyImageBlob(blob))?.type === blob.type
    }
    const size = await readImageSize(blob, signal)
    onSize?.(size)
    return true
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

const blobUrls = new WeakMap<Blob, { url: string; refs: number }>()

export function acquireLocalImageUrl(blob: Blob) {
  const existing = blobUrls.get(blob)
  if (existing) {
    existing.refs += 1
    return existing.url
  }
  const url = URL.createObjectURL(blob)
  blobUrls.set(blob, { url, refs: 1 })
  return url
}

export function releaseLocalImageUrl(blob: Blob, onLastRelease?: (blob: Blob) => void) {
  const existing = blobUrls.get(blob)
  if (!existing) return
  existing.refs -= 1
  if (existing.refs <= 0) {
    blobUrls.delete(blob)
    URL.revokeObjectURL(existing.url)
    onLastRelease?.(blob)
  }
}

export function canReadImageFile(type: string) {
  return !type || type === 'application/octet-stream' || type.startsWith('image/')
}

export function hasReadableImageTransfer(transfer: DataTransfer) {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file')
  return !items.length || items.some(({ type }) => canReadImageFile(type))
}

export function transferredImages(transfer: DataTransfer) {
  const files = Array.from(transfer.files)
  if (!files.length) {
    for (const item of transfer.items) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  return files.filter((file) => canReadImageFile(file.type))
}

export function WorkspaceImage({ source, ...props }: Omit<ComponentProps<'img'>, 'src'> & { source: ImageSource }) {
  const image = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const element = image.current
    if (!element || typeof source === 'string') return
    const url = acquireLocalImageUrl(source.blob)
    element.src = url
    return () => releaseLocalImageUrl(source.blob)
  }, [source])

  return <img {...props} ref={image} src={typeof source === 'string' ? source : undefined} />
}
