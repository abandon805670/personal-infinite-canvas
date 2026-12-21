import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps } from 'react'
import { acquireLocalImageUrl, releaseLocalImageUrl } from './WorkspaceImage'
import { releasePreview, requestPreview, retainPreview } from './canvasPreviewQueue'
import type { ImageSize } from './projects'

// Unknown dimensions are measured from the original on the same element.
// Never report a preview's natural size or pass a preview to the editing tools.
export function CanvasPreviewImage({ blob, size, edge, priority, onOriginalSize, ...props }: {
  blob: Blob; size?: ImageSize; edge: number; priority: number
  onOriginalSize?: (size: ImageSize) => void
} & Omit<ComponentProps<'img'>, 'src' | 'onLoad'>) {
  const image = useRef<HTMLImageElement>(null)
  const shown = useRef<Blob>(undefined)
  const width = size?.width, height = size?.height

  useLayoutEffect(() => {
    const element = image.current
    return () => {
      element?.removeAttribute('src')
      if (shown.current) releaseLocalImageUrl(shown.current, releasePreview)
      shown.current = undefined
    }
  }, [blob])

  useLayoutEffect(() => {
    const element = image.current
    if (!element) return
    let pending: Blob | undefined
    let decoder: HTMLImageElement | undefined
    function cancelDecode() {
      if (pending) releaseLocalImageUrl(pending, releasePreview)
      pending = undefined
      decoder?.removeAttribute('src')
    }
    const display = (next: Blob, provisional = false) => {
      if (provisional && shown.current) return
      if (shown.current === next || next === pending) return
      cancelDecode()
      if (next !== blob) retainPreview(next)
      const url = acquireLocalImageUrl(next)
      const swap = () => {
        const previous = shown.current
        shown.current = next
        element.src = url
        if (next === blob) delete element.dataset.preview
        else element.dataset.preview = ''
        if (previous) releaseLocalImageUrl(previous, releasePreview)
      }
      if (!shown.current) return swap()
      // Hold both URLs until the replacement is decoded. A quick reverse zoom
      // cancels just this pending swap, leaving the current picture untouched.
      pending = next
      decoder = new Image()
      decoder.src = url
      void decoder.decode().then(() => {
        if (pending !== next) return
        pending = undefined
        swap()
      }, () => {
        if (pending !== next) return
        cancelDecode()
        if (next !== blob) display(blob)
      })
    }

    function fallback() { if (shown.current !== blob) display(blob) }
    element.addEventListener('error', fallback)
    const cancel = width && height ? requestPreview(blob, { width, height }, edge, priority, display) : display(blob)
    return () => {
      cancel?.()
      cancelDecode()
      element.removeEventListener('error', fallback)
    }
  }, [blob, width, height, edge, priority])
  return <img {...props} ref={image} decoding="async" onLoad={({ currentTarget }) => {
    if (shown.current !== blob || !onOriginalSize) return
    const { naturalWidth, naturalHeight } = currentTarget
    if (width !== naturalWidth || height !== naturalHeight) onOriginalSize({ width: naturalWidth, height: naturalHeight })
  }} />
}
