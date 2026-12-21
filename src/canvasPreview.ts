import type { ImageSize } from './projects'

export const previewTiers = [96, 192, 384, 768, 1536]

// Oversample the actual screen footprint, including Retina and the slack in
// canvasWindow. A zero tier means the original has more useful detail.
export function previewEdge(size: ImageSize, pixels: number) {
  const edge = previewTiers.find(value => value >= pixels * 1.45)
  return edge && edge * 1.2 < Math.max(size.width, size.height) ? edge : 0
}

export function previewDimensions({ width, height }: ImageSize, edge: number) {
  const scale = edge / Math.max(width, height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// Never flatten an animation into its first frame. If a long PNG header is
// inconclusive, leave the original alone.
export async function canPreview(blob: Blob) {
  if (blob.type === 'image/jpeg') return true
  if (blob.type === 'image/webp') {
    const bytes = new Uint8Array(await blob.slice(0, 21).arrayBuffer())
    return bytes.length === 21 && (String.fromCharCode(...bytes.slice(12, 16)) !== 'VP8X' || !(bytes[20] & 2))
  }
  if (blob.type !== 'image/png') return false
  const view = new DataView(await blob.slice(0, 65536).arrayBuffer())
  for (let offset = 8; offset + 8 <= view.byteLength; offset += view.getUint32(offset) + 12) {
    const type = view.getUint32(offset + 4)
    if (type === 0x6163544c) return false // acTL
    if (type === 0x49444154) return true // IDAT
  }
  return false
}

export type PreviewWork = { blob: Blob } & (ImageSize | { compact: true })

export class PreviewCache {
  private readonly entries = new Map<string, Blob>()
  private readonly candidates = new WeakMap<Blob, string>()
  private readonly released = new Set<string>()
  private bytes = 0
  private readonly maxBytes: number
  private readonly maxCount: number

  constructor(maxBytes = 48 * 1024 * 1024, maxCount = 800) {
    this.maxBytes = maxBytes
    this.maxCount = maxCount
  }

  get(key: string) {
    const entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
      this.entries.set(key, entry)
    }
    return entry
  }

  put(key: string, blob: Blob, compactable = false) {
    this.remove(key)
    if (!blob.size || blob.size > this.maxBytes) return
    this.entries.set(key, blob)
    if (compactable) this.candidates.set(blob, key)
    this.bytes += blob.size
    while (this.bytes > this.maxBytes || this.entries.size > this.maxCount) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.remove(oldest)
    }
  }

  // A prefetch may probe the cache without displaying anything. Only cancel
  // pending compression when a card actually takes a URL for the preview.
  retain(blob: Blob) {
    const key = this.candidates.get(blob)
    if (key !== undefined) this.released.delete(key)
  }

  // Keep only keys in the background queue, so eviction still frees the blob.
  release(blob: Blob) {
    const key = this.candidates.get(blob)
    if (key === undefined) return false
    this.released.add(key)
    return true
  }

  get hasReleased() { return this.released.size > 0 }

  takeReleased() {
    const key = this.released.values().next().value
    if (key === undefined) return
    this.released.delete(key)
    const blob = this.entries.get(key)!
    this.candidates.delete(blob)
    return { key, blob }
  }

  replaceIfSmaller(key: string, current: Blob, next: Blob) {
    if (this.entries.get(key) !== current || !next.size || next.size >= current.size) return
    this.bytes -= current.size - next.size
    this.entries.set(key, next) // Preserve recency. Never resurrect an evicted entry.
  }

  private remove(key: string) {
    const entry = this.entries.get(key)
    if (entry) {
      this.candidates.delete(entry)
      this.released.delete(key)
      this.bytes -= entry.size
      this.entries.delete(key)
    }
  }
}
