import { maxSvgBytes, staticSvg } from './static-svg.mjs'

// Shared by the task server and the browser. Only inspect a prefix, even for 8K images.
const headerSize = 16 * 1024

function svgRoot(bytes) {
  // Skip the XML prolog, comments and an optional SVG doctype, never search inside HTML.
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  let text = new TextDecoder(encoding).decode(bytes).trimStart()
  while (/^<\?xml(?:-stylesheet)?\s/.test(text) || text.startsWith('<!--') || /^<!DOCTYPE\s+svg\b/.test(text)) {
    const end = text.startsWith('<?') ? '?>' : text.startsWith('<!--') ? '-->' : '>'
    const index = text.indexOf(end)
    if (index < 0) return false
    text = text.slice(index + end.length).trimStart()
  }
  return /^<svg(?:\s|\/?>)/.test(text)
}

export function detectImageMime(bytes) {
  const header = String.fromCharCode(...bytes.subarray(0, 16))
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(header)) return 'image/gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp'
  if (header.startsWith('BM')) return 'image/bmp'
  if (header.startsWith('II*\0') || header.startsWith('MM\0*')) return 'image/tiff'
  if (header.startsWith('\0\0\x01\0')) return 'image/x-icon'
  if (header.slice(4, 8) === 'ftyp') {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(0)
    const box = String.fromCharCode(...bytes.subarray(0, Math.min(size, headerSize)))
    const brands = [box.slice(8, 12), ...(box.slice(16).match(/.{4}/gs) ?? [])]
    if (brands.some(brand => brand === 'avif' || brand === 'avis')) return 'image/avif'
    if (brands.some(brand => /^(?:heic|heix|hevc|hevx)$/.test(brand))) return 'image/heic'
    if (brands.includes('mif1') || brands.includes('msf1')) return 'image/heif'
  }
  if (svgRoot(bytes.subarray(0, headerSize))) return 'image/svg+xml'
}

export function safeImageMime(bytes) {
  const mime = detectImageMime(bytes)
  if (mime !== 'image/svg+xml' || staticSvg(bytes)) return mime
}

export async function identifyImageBlob(blob) {
  const bytes = new Uint8Array(await blob.slice(0, headerSize).arrayBuffer())
  const mime = detectImageMime(bytes)
  if (mime === 'image/svg+xml' && (blob.size > maxSvgBytes ||
      !staticSvg(blob.size <= headerSize ? bytes : new Uint8Array(await blob.arrayBuffer())))) return
  if (mime) return mime === blob.type ? blob : blob.slice(0, blob.size, mime)
}
