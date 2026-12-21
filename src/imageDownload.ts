import { identifyImageBlob } from '../scripts/image-mime.mjs'
import { downloadBlob } from './downloadBlob'
import type { ImageSource } from './projects'

const extensions: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/tiff': 'tif',
  'image/vnd.microsoft.icon': 'ico', 'image/x-icon': 'ico', 'image/x-ms-bmp': 'bmp',
}
const imageSuffix = /\.(avif|bmp|gif|heic|heif|ico|jpe?g|png|svg|tiff?|webp)$/i

export function remoteImageUrl(source: string) {
  if (!URL.canParse(source, document.baseURI)) return
  const url = new URL(source, document.baseURI)
  if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) return url.href
}

async function originalBlob(source: ImageSource, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (typeof source !== 'string') return source.blob
  const href = remoteImageUrl(source) ?? (/^data:image\//i.test(source) ? source : undefined)
  if (!href) throw new Error('图片地址不可用')
  const timeout = AbortSignal.timeout(15_000)
  const response = await fetch(href, {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) throw new Error('无法读取原图')
  return response.blob()
}

function filename(name: string, mime: string, resultNumber?: number) {
  const safeName = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[ .]+$/, '') || '图片'
  const suffix = imageSuffix.exec(safeName)
  const extension = extensions[mime] ?? (/^image\/([a-z0-9]+)$/.exec(mime)?.[1] || undefined)
  if (!extension) return resultNumber === undefined ? safeName : `${safeName}-${resultNumber}`
  const existing = suffix?.[1].toLowerCase().replace(/^jpeg$/, 'jpg').replace(/^tiff$/, 'tif')
  const finalExtension = suffix && existing === extension ? suffix[1] : extension
  const base = suffix ? safeName.slice(0, suffix.index) || '图片' : safeName
  return `${base}${resultNumber === undefined ? '' : '-' + resultNumber}.${finalExtension}`
}

export async function readOriginalImage(source: ImageSource, signal?: AbortSignal) {
  const blob = await identifyImageBlob(await originalBlob(source, signal))
  if (!blob) throw new Error('无法读取原图')
  return blob
}

export async function downloadOriginalImage(source: ImageSource, name: string, resultNumber?: number) {
  const blob = await readOriginalImage(source)
  downloadBlob(blob, filename(name, blob.type, resultNumber))
}
