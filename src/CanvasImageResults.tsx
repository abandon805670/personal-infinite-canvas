import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ImageAssetStatus } from './assetLibraryData'
import { CanvasImageResultPictures } from './CanvasImageResultPictures'
import { downloadOriginalImage } from './imageDownload'
import { activeImageBatch, imageResultBatches } from './projects'
import type { ImageNode, ImageResult, ImageResultBatch, ImageSize } from './projects'
import { batchResults } from './useImageBatchTransition'
import type { ImageBatchControls } from './useImageBatchTransition'
import { useImageResultStackMotion } from './useImageResultStackMotion'
import type { CustomStyle } from './ui'
import downIcon from './assets/image-card/result-down.svg'
import assetIcon from './assets/image-card/result-asset.svg'
import duplicateIcon from './assets/image-card/result-duplicate.svg'
import downloadIcon from './assets/image-card/result-download.svg'
import './canvas-image-results.css'

interface ResultsProps {
  node: ImageNode
  selected: boolean
  editing: boolean
  expanded: boolean
  controls?: ImageBatchControls
  from?: ImageResult[]
  to?: ImageResult[]
  onToggle: () => void
  onUpdate: (update: (node: ImageNode) => ImageNode) => void
  onSize: (image: ImageResult, size: ImageSize) => void
  assetStatus: (result: ImageResult) => ImageAssetStatus | undefined
  onAddAsset: (result: ImageResult) => void
  onDuplicate: (result: ImageResult) => void
}

interface ActionsProps extends Pick<ResultsProps, 'assetStatus' | 'onAddAsset' | 'onDuplicate'> {
  result: ImageResult
  name: string
  batchSize: number
  onMakeMain: (restoreFocus: boolean) => void
}

function ResultActions({ result, name, batchSize, assetStatus, onAddAsset, onDuplicate, onMakeMain }: ActionsProps) {
  const status = assetStatus(result)
  const assetLabel = status === 'saved' ? '已加入资产' : status === 'saving' ? '正在加入资产' : '加入资产'
  const [downloadState, setDownloadState] = useState<'busy' | 'failed'>()

  async function download() {
    setDownloadState('busy')
    try {
      await downloadOriginalImage(result.source, name, batchSize > 1 ? result.index + 1 : undefined)
      setDownloadState(undefined)
    } catch {
      setDownloadState('failed')
    }
  }

  return <div className="canvas-result-actions" role="group" aria-label={`第 ${result.index + 1} 张图的操作`}>
    <div className="canvas-result-action-icons">
      <button type="button" aria-label={assetLabel} title={assetLabel}
        disabled={status === 'saved' || status === 'saving'} onClick={() => onAddAsset(result)}>
        <img src={assetIcon} alt="" />
      </button>
      <button type="button" aria-label="复制为新节点" title="复制为新节点" onClick={() => onDuplicate(result)}>
        <img src={duplicateIcon} alt="" />
      </button>
      <button type="button" aria-label="下载此张原图" title="下载原图" disabled={downloadState === 'busy'} onClick={download}>
        <img src={downloadIcon} alt="" />
      </button>
    </div>
    <button type="button" className="canvas-result-make-main"
      onClick={(event) => onMakeMain(event.detail === 0)}>设为主图</button>
    {(downloadState === 'failed' || status === 'failed') && <span className="canvas-result-error" role="status">
      {downloadState === 'failed' ? '下载失败' : '加入资产失败'}
    </span>}
  </div>
}

export function CanvasImageResults({ node, selected, editing, expanded, controls, from, to, onToggle, onUpdate, onSize, assetStatus, onAddAsset, onDuplicate }: ResultsProps) {
  const countControl = useRef<HTMLButtonElement>(null)
  const gallery = useRef<HTMLDivElement>(null)
  const stack = useRef<HTMLSpanElement>(null)
  const nextFocus = useRef<'gallery' | 'count'>(undefined)
  const panelId = useId()

  const batches = useMemo(() => imageResultBatches(node), [node])
  const total = batches.reduce((count, batch) => count + batch.results.length, 0)
  const batch = activeImageBatch(node, batches)
  const [retainedBatch, setRetainedBatch] = useState<ImageResultBatch>()
  useLayoutEffect(() => {
    if (expanded && total > 1) setRetainedBatch(batch)
  }, [batch, expanded, total])
  const moving = useImageResultStackMotion(gallery, stack, expanded, selected && total > 1 && Boolean(batch),
    () => setRetainedBatch(undefined))

  useLayoutEffect(() => {
    if (!selected) nextFocus.current = undefined
    if (nextFocus.current === 'gallery' && expanded) {
      gallery.current?.querySelector<HTMLButtonElement>('.canvas-result-make-main')?.focus({ preventScroll: true })
      nextFocus.current = undefined
    } else if (nextFocus.current === 'count' && selected && !expanded) {
      countControl.current?.focus({ preventScroll: true })
      nextFocus.current = undefined
    }
  }, [expanded, selected])

  if (total < 2 || !batch) return null

  const visibleBatch = expanded ? batch : selected ? retainedBatch : undefined
  const results = visibleBatch ? batchResults(visibleBatch) : []
  const transition = controls?.transition
  const animating = expanded && transition?.phase === 'animating'
  const preparing = expanded && transition?.phase === 'loading'
  const tabs = expanded ? [...batches].reverse() : []
  const activeTab = tabs.findIndex(({ order }) => order === batch.order)
  const tileCount = expanded ? Math.max(results.length, from?.length ?? 0, to?.length ?? 0) - 1 : results.length - 1
  const actions = { name: node.name || '图片', batchSize: results.length, assetStatus, onAddAsset, onDuplicate }

  function makeMain(result: ImageResult, restoreFocus: boolean) {
    if (result.index !== results[0].index) {
      onUpdate((image) => ({
        ...image, results: undefined, resultIndex: undefined,
        resultBatches: imageResultBatches(image).map((item) =>
          item.order === result.order ? { ...item, mainIndex: result.index } : item),
      }))
    }
    if (restoreFocus) nextFocus.current = 'count'
    onToggle()
  }

  return <>
    <span ref={stack} className="canvas-result-stack" aria-hidden="true"
      data-open={selected && !expanded || undefined} data-double={total > 2 || undefined}
      data-stack-motion={moving && tileCount > 0 ? Math.min(2, tileCount) : undefined} />
    <button ref={countControl} className="canvas-result-count" type="button" data-canvas-result-control
      data-present={selected || undefined} hidden={expanded} inert={!selected || editing}
      aria-label={`${expanded ? '收起' : '展开'}生成结果，共 ${total} 张`} aria-expanded={expanded}
      aria-controls={expanded ? panelId : undefined} onClick={(event) => {
        if (!selected) return
        if (!expanded && event.detail === 0) nextFocus.current = 'gallery'
        onToggle()
      }}>
      {total}张
      <img className="canvas-result-chevron" src={downIcon} alt="" />
    </button>
    {visibleBatch && <div ref={gallery} className="canvas-result-gallery" id={panelId} data-canvas-result-control
      data-stack-motion={moving || undefined} inert={!expanded} aria-hidden={!expanded || undefined}
      role="group" aria-label="当前批次的生成结果">
      {expanded && <div className="canvas-result-front" inert={animating}>
        <ResultActions key={batch.order + ':' + results[0].index} result={results[0]} {...actions}
          onMakeMain={(restoreFocus) => makeMain(results[0], restoreFocus)} />
      </div>}
      <div className="canvas-result-strip" inert={animating}>
        {Array.from({ length: tileCount }, (_, slot) => {
          const index = slot + 1
          const result = results[index]
          const previous = expanded ? from?.[index] : undefined
          const next = expanded ? to?.[index] : undefined
          const motion = preparing && !result ? 'hidden'
            : animating && !previous ? 'enter' : animating && !next ? 'exit' : undefined
          return <div key={index} className="canvas-result-tile" data-batch-tile={motion}
            style={{ '--canvas-result-stack-order': -index } as CustomStyle} aria-hidden={!result || undefined}>
            <div className="canvas-result-pictures">
              <CanvasImageResultPictures result={result} from={previous} to={next} controls={expanded ? controls : undefined}
                onSize={onSize} />
            </div>
            {expanded && result && <ResultActions key={result.order + ':' + result.index} result={result} {...actions}
              onMakeMain={(restoreFocus) => makeMain(result, restoreFocus)} />}
          </div>
        })}
      </div>
      {expanded && batches.length > 1 && <div className="canvas-result-batches" role="group" aria-label="切换生成批次">
        <span className="canvas-result-batch-highlight" aria-hidden="true"
          style={{ '--canvas-result-batch-index': activeTab } as CustomStyle} />
        {tabs.map(({ order, results: images }, index) => {
          const label = `第 ${index + 1} 次生成，${images.length} 张`
          return <button type="button" key={order} aria-label={label} title={label} aria-pressed={order === batch.order}
            aria-busy={preparing && order === transition.to.order || undefined} onClick={() => controls?.selectBatch(order)} />
        })}
        {!transition && controls?.failed && <span className="canvas-result-batch-error" role="status">目标批次图片加载失败</span>}
      </div>}
    </div>}
  </>
}
