import { memo } from 'react'
import type { RefObject } from 'react'
import { artwork } from './artwork'
import type { CanvasProps } from './Canvas'
import type { CanvasNodeZoom } from './canvasNodeZoom'
import type { ImageEditor } from './CanvasCardSelection'
import { CanvasCardPorts } from './CanvasConnections'
import type { CanvasPort } from './CanvasConnections'
import { CanvasGenerationOverlay } from './CanvasGenerationOverlay'
import { CanvasImageResults } from './CanvasImageResults'
import { CanvasImageResultPictures } from './CanvasImageResultPictures'
import { InlineNameInput } from './InlineNameInput'
import { imageCardDimensions } from './imageCardGeometry'
import type { ImageCardLayout } from './imageCardGeometry'
import { imageCardTags } from './imageCardTags'
import type { ImageGenerationStatus } from './imageGeneration'
import { displayedImageResult, imageResultBatches } from './projects'
import type { CanvasPoint, ImageResult, ImageSize } from './projects'
import { imageBatchTransitionDuration } from './useImageBatchTransition'
import type { ImageBatchControls } from './useImageBatchTransition'
import { px } from './ui'
import type { CustomStyle } from './ui'

function GeneratingBadge() {
  return <span className="canvas-generation-badge">
    <span className="canvas-generation-spinner" aria-hidden="true">
      <svg width="6.8625" height="6.8625" viewBox="0 0 6.8625 6.8625" fill="none">
        <path d="M6.35625 3.43125C6.35625 4.00976 6.1847 4.57528 5.8633 5.05629C5.5419 5.53731 5.08507 5.91221 4.5506 6.1336C4.01613 6.35498 3.42801 6.41291 2.86061 6.30005C2.29322 6.18718 1.77203 5.90861 1.36296 5.49954C0.953896 5.09047 0.675316 4.56928 0.562455 4.00189C0.449593 3.43449 0.507518 2.84637 0.728904 2.3119C0.95029 1.77743 1.32519 1.3206 1.80621 0.999201C2.28722 0.677798 2.85274 0.50625 3.43125 0.50625"
          pathLength={1} stroke="#d8d8d8" strokeWidth={1.0125} strokeLinecap="round" />
      </svg>
    </span>
    生成中
  </span>
}

export type CardEvents = Pick<CanvasProps, 'onImageSize' | 'onUpdateNode' | 'onAddImageAsset' | 'onDuplicateResult'> & {
  selectCard: (id: string) => void
  startRename: (id: string) => void
  finishRename: (id: string) => void
  toggleResults: () => void
  referencePickAction: (id: string) => (() => void) | undefined
}

interface Props {
  node: ImageCardLayout
  zoom: CanvasNodeZoom
  selectedCard: RefObject<HTMLElement | null>
  panReady: RefObject<boolean>
  events: RefObject<CardEvents>
  selected: boolean
  entering: boolean
  dragging: boolean
  boxed: boolean
  highlighted: boolean
  renaming: boolean
  pickingReferences: boolean
  pickReference: boolean
  target: boolean
  connectingPort?: CanvasPort
  hover?: CanvasPoint & { port: CanvasPort }
  editing?: ImageEditor
  blurFilter: string
  blurRadius?: number
  status?: ImageGenerationStatus
  expanded: boolean
  previewTier: number
  priority: number
  batchControls?: ImageBatchControls
  previousResults?: ImageResult[]
  upcomingResults?: ImageResult[]
  imageAssetStatus?: CanvasProps['imageAssetStatus']
}

export const CanvasImageCard = memo(function CanvasImageCard({
  node, zoom, selectedCard, panReady, events, selected, entering, dragging, boxed, highlighted,
  renaming, pickingReferences, pickReference, target, connectingPort, hover, editing,
  blurFilter, blurRadius, status, expanded, previewTier, priority, batchControls, previousResults, upcomingResults, imageAssetStatus,
}: Props) {
  const transition = batchControls?.transition
  const name = node.name || '图片'
  const tag = node.tagColor && imageCardTags.find(({ id }) => id === node.tagColor)
  const result = editing?.result ?? displayedImageResult(node)
  const batches = result && !node.uploadedSize ? imageResultBatches(node) : undefined
  const hasGallery = batches && (batches.length > 1 || batches[0]?.results.length > 1)
  const frameSize = editing && result?.size ? imageCardDimensions(undefined, result.size) : node
  const onSize = (image: ImageResult, size: ImageSize) => events.current.onImageSize(node.id, image, size)
  const generating = status?.running && !status.queued && !status.recovery
  const hasTaskImages = node.pendingTask && node.resultBatches?.some(batch => batch.taskId === node.pendingTask?.id && batch.results.length)
  const queued = status?.running && status.queued
  const nodeStyle: CustomStyle = {
    left: px(node.x),
    top: px(node.y),
    '--canvas-image-width': px(frameSize.width),
    '--canvas-image-height': px(frameSize.height),
    ...(editing?.mode === 'blur' && { '--canvas-blur-filter': 'url(#' + blurFilter + ')' }),
    '--canvas-batch-duration': `${imageBatchTransitionDuration}ms`,
  }
  function attach(card: HTMLElement | null) {
    if (!card) return
    if (selected) selectedCard.current = card
    const detach = zoom.attach(card, frameSize.width, selected)
    return () => {
      if (selectedCard.current === card) selectedCard.current = null
      detach()
    }
  }
  return <article ref={attach} data-node-id={node.id}
    className={['canvas-image-node', entering && 'is-entering', selected && 'is-selected',
      dragging && 'is-dragging', generating && 'is-generating', queued && 'is-queued', connectingPort && 'is-connection-source',
      target && 'is-connection-target'].filter(Boolean).join(' ')}
    data-port-following={hover ? '' : undefined}
    data-connecting-port={connectingPort}
    data-box-selected={boxed ? '' : undefined}
    data-box-highlight={highlighted ? '' : undefined}
    data-reference-candidate={pickReference ? '' : undefined}
    data-batch-transition={transition?.phase}
    data-image-editor={editing?.mode}
    onClick={pickReference ? () => events.current.referencePickAction(node.id)?.() : undefined}
    aria-label={node.name || result ? '图片卡片 ' + name : '空白图片卡片'} style={nodeStyle}>
    {editing?.mode === 'blur' && <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
      <filter id={blurFilter} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feGaussianBlur stdDeviation={blurRadius} edgeMode="duplicate" />
      </filter>
    </svg>}
    <p className="canvas-image-label">
      <img src={artwork.imageLabel} alt="" />
      <span className="canvas-image-title">
        {renaming
          ? <InlineNameInput name={name} label="图片卡片名称" className="canvas-card-name-input" onFinish={(value, restoreFocus) => {
              if (value && value !== name) events.current.onUpdateNode(node.id, (image) => ({ ...image, name: value }))
              events.current.finishRename(node.id)
              if (restoreFocus) selectedCard.current?.querySelector<HTMLButtonElement>('.canvas-image-placeholder')?.focus({ preventScroll: true })
            }} />
          : <span className="canvas-card-name" title={node.name}>{name}</span>}
        <span className="canvas-image-tag" role="img" aria-label={tag ? `${tag.label}标签` : undefined}
          aria-hidden={!tag || undefined} data-assigned={Boolean(tag) || undefined}
          style={tag ? { backgroundColor: tag.color } : undefined} />
      </span>
      {generating && <GeneratingBadge />}
      {status?.running && status.recovery && <span className="canvas-generation-badge">{status.recovery.label}</span>}
      {queued && <span className="canvas-generation-badge">排队中</span>}
    </p>
    <button type="button" className="canvas-image-placeholder"
      aria-label={pickReference ? '添加上游卡片「' + name + '」' : node.name ? '选择图片卡片 ' + name : '选择图片卡片'}
      aria-pressed={selected || boxed}
      aria-keyshortcuts={selected && result ? 'Meta+C Control+C' : undefined}
      aria-busy={status?.running || undefined}
      aria-disabled={pickingReferences && !pickReference ? true : undefined}
      onClick={(event) => { if (event.detail === 0 && !panReady.current && !pickingReferences) events.current.selectCard(node.id) }}
      onKeyDown={(event) => {
        if (event.key === ' ') event.stopPropagation()
        if (event.key === 'F2' && !panReady.current && !pickingReferences) {
          event.preventDefault()
          events.current.startRename(node.id)
        }
      }}>
      {result ? <CanvasImageResultPictures main result={result}
        preview={editing || expanded ? undefined : { edge: selected || generating ? 0 : previewTier, priority }}
        from={previousResults?.[0]} to={upcomingResults?.[0]}
        controls={transition ? batchControls : undefined}
        onSize={onSize} />
        : <img src={artwork.imagePlaceholder} alt="" />}
      {!editing && (generating || status?.running === false && status.completed) &&
        <CanvasGenerationOverlay generating={Boolean(generating && !hasTaskImages)} />}
      {result && <span className="canvas-image-edge" aria-hidden="true" />}
      {pickReference && <span className="canvas-reference-hover" aria-hidden="true" />}
    </button>
    {hasGallery && <CanvasImageResults node={node} selected={selected}
      editing={Boolean(editing)}
      expanded={expanded}
      controls={batchControls} from={previousResults} to={upcomingResults}
      onToggle={() => events.current.toggleResults()} onUpdate={(update) => events.current.onUpdateNode(node.id, update)} onSize={onSize}
      assetStatus={(result) => imageAssetStatus?.(node, result)} onAddAsset={(result) => events.current.onAddImageAsset(node, result)}
      onDuplicate={(result) => {
        const id = events.current.onDuplicateResult(node, result)
        if (id) events.current.selectCard(id)
      }} />}
    {generating && <span className="canvas-generation-outline" aria-hidden="true" />}
    <CanvasCardPorts input={!node.uploadedSize} portStyle={(port) => hover?.port === port
        ? { '--canvas-port-shift-x': px(hover.x), '--canvas-port-shift-y': px(hover.y) } : undefined} />
  </article>
})
