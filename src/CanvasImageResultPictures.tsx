import { CanvasPreviewImage } from './CanvasPreviewImage'
import { WorkspaceImage } from './WorkspaceImage'
import type { ImageResult, ImageSize } from './projects'
import { px } from './ui'
import type { CustomStyle } from './ui'
import type { ImageBatchControls, ImageBatchTransition } from './useImageBatchTransition'

interface Picture {
  image: ImageResult | undefined
  size?: ImageSize
  motion?: 'hidden' | 'base' | 'enter' | 'uncover'
  coverFrame?: boolean
}

function pictureSize(size?: ImageSize, coverFrame?: boolean): CustomStyle | undefined {
  if (!size) return
  if (!coverFrame) return { '--canvas-picture-width': px(size.width), '--canvas-picture-height': px(size.height) }
  // Keep the layer proportional while covering a frame that grows on one axis and shrinks on the other.
  const ratio = size.width / size.height
  return {
    '--canvas-picture-width': `max(var(--canvas-image-width), calc(var(--canvas-image-height) * ${ratio}))`,
    '--canvas-picture-height': `max(var(--canvas-image-height), calc(var(--canvas-image-width) / ${ratio}))`,
  }
}

function transitionPictures(transition: ImageBatchTransition, from?: ImageResult, to?: ImageResult): Picture[] {
  if (transition.phase === 'loading') return [{ image: from }, { image: to, motion: 'hidden' }]
  const { fromSize, toSize } = transition
  const fromCoversTo = fromSize.width >= toSize.width && fromSize.height >= toSize.height
  const toCoversFrom = toSize.width >= fromSize.width && toSize.height >= fromSize.height
  // For nested bounds, keep the larger image underneath to fill the moving edges.
  if (from && to && toCoversFrom && !fromCoversTo) {
    return [{ image: from, size: fromSize, motion: 'uncover' }, { image: to, size: toSize, motion: 'base' }]
  }
  const coverFrame = Boolean(from && to && !fromCoversTo && !toCoversFrom)
  return [
    { image: from, size: fromSize, motion: 'base', coverFrame },
    { image: to, size: toSize, motion: from ? 'enter' : 'base', coverFrame },
  ]
}

export function CanvasImageResultPictures({ result, from, to, controls, main, onSize, preview }: {
  result?: ImageResult
  from?: ImageResult
  to?: ImageResult
  controls?: ImageBatchControls
  main?: boolean
  preview?: { edge: number; priority: number }
  onSize: (result: ImageResult, size: ImageSize) => void
}) {
  const transition = controls?.transition
  const pictures = transition ? transitionPictures(transition, from, to) : [{ image: result }]
  return pictures.map(({ image, size, motion, coverFrame }) => {
    if (!image) return null
    const active = image.order === result?.order && image.index === result.index
    const preparing = transition?.phase === 'loading' && motion === 'hidden'
    const activeClass = main ? 'canvas-image-result' : 'canvas-result-thumbnail'
    const key = image.order + ':' + image.index
    if (main && preview && !transition && typeof image.source !== 'string') {
      return <CanvasPreviewImage key={key} className="canvas-batch-picture canvas-image-result"
        blob={image.source.blob} size={image.size} edge={preview.edge} priority={preview.priority}
        onOriginalSize={(size) => onSize(image, size)}
        alt="" draggable={false} referrerPolicy="no-referrer" />
    }
    return <WorkspaceImage key={key} source={image.source}
      className={'canvas-batch-picture' + (active ? ' ' + activeClass : '')}
      style={pictureSize(size, coverFrame)} data-batch-picture={motion}
      aria-hidden={!active || undefined} alt={active && !main ? `第 ${image.index + 1} 张生成图` : ''}
      draggable={false} referrerPolicy="no-referrer"
      onError={preparing ? () => controls?.fail(transition.token) : undefined}
      onLoad={(event) => {
        const element = event.currentTarget
        const dimensions = { width: element.naturalWidth, height: element.naturalHeight }
        if (preparing) {
          void element.decode().then(() => controls?.imageReady(transition.token, image.index, dimensions),
            () => controls?.fail(transition.token))
        } else if (active && (image.size?.width !== dimensions.width || image.size.height !== dimensions.height)) {
          onSize(image, dimensions)
        }
      }} />
  })
}
