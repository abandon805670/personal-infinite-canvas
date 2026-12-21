import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, RefObject } from 'react'
import { artwork } from './artwork'
import { ImageGridPicker, ImageGridPreview } from './CanvasImageGridSplit'
import { CanvasImageAnnotation } from './CanvasImageAnnotation'
import { CanvasImageBlur } from './CanvasImageBlur'
import type { AnnotationTool } from './CanvasImageAnnotation'
import { reduceMotion } from './CanvasZoom'
import type { ImageAssetStatus } from './assetLibraryData'
import type { ImageGridSize, ImageGridTile } from './imageGrid'
import { useSlidingHighlights } from './settings/controls'
import { CanvasParameterSegments } from './CanvasParameterSegments'
import { localImage, WorkspaceImage } from './WorkspaceImage'
import {
  imageComplexityLevel, imageComplexityOptions, imageQualityLevel, imageQualityOptions,
  imageThinkingLevel, imageThinkingOptions, supportsImageComplexity, useChannelModels,
} from './settings/imageModels'
import type { ImageModelOption } from './settings/imageModels'
import { imageCardLabelGap, imageCardLabelHeight, imageRatio, imageRatioOptions } from './imageCardGeometry'
import { imageCardTags } from './imageCardTags'
import { isNanoBanana3 } from './settings/channelData'
import { imageCounts, imageResolutions } from './settings/preferencesData'
import { imageGenerationPrice } from './imageGenerationPrice'
import { referenceBitmap } from './imageGeneration'
import type { ImageGenerationStatus } from './imageGeneration'
import { copyOriginalImage } from './imageClipboard'
import { downloadOriginalImage, remoteImageUrl } from './imageDownload'
import { activeImageBatch, currentImageDraft, displayedImageResult, imageResultBatches } from './projects'
import type { CanvasReference, CanvasViewport, ImageBatchSettings, ImageEditMode, ImageGenerationDraft, ImageNode, ImageReference, ImageResult, ImageSize, ImageSource, MediaNode, TextGenerationDraft } from './projects'
import { clamp, px } from './ui'
import type { CustomStyle } from './ui'
import { referenceOffset, useReferenceDrag } from './useReferenceDrag'
import annotationIcon from './assets/image-card/toolbar-annotation.svg'
import annotationCloseIcon from './assets/image-card/annotation-close.svg'
import annotationBrushIcon from './assets/image-card/annotation-brush.svg'
import annotationRectangleIcon from './assets/image-card/annotation-rectangle.svg'
import annotationEraserIcon from './assets/image-card/annotation-eraser.svg'
import gridSplitIcon from './assets/image-card/toolbar-grid-split.svg'
import blurOutlineIcon from './assets/image-card/toolbar-blur-outline.svg'
import blurDotsIcon from './assets/image-card/toolbar-blur-dots.svg'
import tagIcon from './assets/image-card/toolbar-tag.svg'
import addAssetIcon from './assets/image-card/toolbar-folder.svg'
import downloadIcon from './assets/image-card/toolbar-download.svg'
import enlargeIcon from './assets/image-card/toolbar-expand.svg'
import trashIcon from './settings/icons/trash.svg'
import addReferenceIcon from './assets/image-card/reference-add.svg'
import removeReferenceIcon from './assets/image-card/reference-remove.svg'
import gptIcon from './assets/image-card/model-gpt.svg'
import bananaIcon from './assets/image-card/model-banana.svg'
import divider from './assets/image-card/divider.svg'
import paramDot from './assets/image-card/param-dot.svg'
import generateReady from './assets/image-card/generate-ready.svg'
import generateMuted from './assets/image-card/generate-muted.svg'
import generateArrow from './assets/image-card/generate-arrow.svg'
import './canvas-image-selection.css'

const banana3Resolutions = [...imageResolutions, '8K']
function parameterGroups(model?: ImageModelOption) {
  const banana3 = isNanoBanana3(model?.id)
  const thinking = imageThinkingOptions(model)
  return [
    { field: 'ratio', label: '宽高比', options: imageRatioOptions },
    { field: 'resolution', label: '分辨率', options: banana3 ? banana3Resolutions : imageResolutions },
    { field: 'detail', label: thinking.length ? '思考级别' : '精细度', options: thinking.length ? thinking : imageQualityOptions(model) },
    { field: 'complexity', label: '构图规划', options: imageComplexityOptions, hidden: !supportsImageComplexity(model) },
    { field: 'outputFormat', label: '输出格式', options: ['自动', 'PNG', 'JPEG'], hidden: !banana3 },
    { field: 'count', label: '生成数量', options: imageCounts },
  ] as const
}
const exampleImage = Object.values(import.meta.glob<string>('./assets/image-card/reference-example.png', {
  eager: true, import: 'default', query: '?url',
})).at(0)
const exampleReference = exampleImage ? { id: 'example', name: '示例参考图', source: exampleImage } : undefined
const referencePreviewHeight = 100
const cardOverlayGap = 12
const annotationTools = [
  { label: '画笔', icon: annotationBrushIcon },
  { label: '矩形', icon: annotationRectangleIcon },
  { label: '橡皮擦', icon: annotationEraserIcon },
] as const
const defaultAnnotationColor = '#FF2300'
const annotationColors = [
  { label: '橙色', value: '#FFB700' },
  { label: '红色', value: defaultAnnotationColor },
  { label: '品红', value: '#FF006B' },
  { label: '紫色', value: '#9A29FE' },
  { label: '蓝色', value: '#008BFF' },
  { label: '白色', value: '#FFFFFF' },
]
type Panel = 'tag' | 'reference' | 'model' | 'parameters' | 'grid' | 'brush-color'
type OpenPanel = { name: Panel; anchor: HTMLButtonElement }
type ReferencePreview = { key: string; anchor: HTMLElement }

function intersectsViewport(bounds: DOMRect, viewport: DOMRect) {
  return bounds.right > viewport.left && bounds.left < viewport.right &&
    bounds.bottom > viewport.top && bounds.top < viewport.bottom
}

type ReferenceEntry = { reference: CanvasReference; linked: boolean; key: string }

function ReferenceThumbnail({ reference: { source, text } }: { reference: CanvasReference }) {
  return <span className={'canvas-reference-thumb' + (source ? '' : ' is-empty')}>
    {source ? <WorkspaceImage source={source} alt="" draggable={false} referrerPolicy="no-referrer" />
      : text !== undefined
        ? <svg width="13.5" height="13.5" viewBox="0 0 13.5 13.5" fill="none" aria-hidden="true">
          <path d="M.72 1h12.06M.72 6.75h7.1M.72 12.5h9.4" stroke="#f2f2f2" strokeOpacity=".25" strokeWidth="1.43" strokeLinecap="round" />
        </svg>
        : <img src={artwork.imagePlaceholder} alt="暂无图片" draggable={false} />}
  </span>
}

function ModelIcon({ protocol }: { protocol: string }) {
  const banana = protocol === 'Gemini'
  return <span className={banana ? 'canvas-model-icon is-banana' : 'canvas-model-icon'}>
    <img src={banana ? bananaIcon : gptIcon} alt="" draggable={false} />
  </span>
}

function navigateOptions(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  if (!options.length) return
  const current = options.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
  event.preventDefault()
  options[next].focus()
}

function ModelList({ id, models, selected, capability, choose }: {
  capability: '生图' | '文本'
  id: string; models: readonly ImageModelOption[]; selected?: string; choose: (value: ImageModelOption) => void
}) {
  const [hovered, setHovered] = useState<string>()
  const { container, activeMarker } = useSlidingHighlights('[data-highlight]')

  return <div id={id} ref={container} className="canvas-model-list" role="listbox" aria-label={capability + '模型'}
    onPointerLeave={() => setHovered(undefined)} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setHovered(undefined)
    }} onKeyDown={navigateOptions}>
    <span ref={activeMarker} className="setting-highlight canvas-model-highlight" aria-hidden="true" />
    {!models.length && <p className="canvas-model-empty">在设置的「渠道」中启用渠道并添加{capability}模型。</p>}
    {models.map((model) => <button type="button" key={model.key} role="option" aria-selected={model.key === selected}
      aria-label={`${model.name} · ${model.channelName}`}
      data-highlight={model.key === (hovered ?? selected) ? '' : undefined}
      onFocus={() => setHovered(model.key)} onPointerEnter={(event) => { if (event.pointerType !== 'touch') setHovered(model.key) }}
      onClick={() => choose(model)}>
      <ModelIcon protocol={model.protocol} />
      <span className="canvas-model-option-name" title={model.name}>{model.name}</span>
      <span className="canvas-model-option-channel" title={model.channelName}>{model.channelName}</span>
    </button>)}
  </div>
}

interface SelectionProps {
  assetStatus?: ImageAssetStatus
  onAddAsset: () => void
  onDelete: () => void
  viewport: CanvasViewport
  nodeScale: number
  canvas: RefObject<HTMLElement | null>
  card: RefObject<HTMLElement | null>
  connectedReferences: CanvasReference[]
  onDisconnect: (sourceId: string) => void
  pickingReferences: boolean
  onReferencePickingChange: (active: boolean) => void
  status?: ImageGenerationStatus
}

export type ImageEditor = { mode: ImageEditMode; result: ImageResult }

interface ImageSelectionProps extends SelectionProps {
  kind: 'image'
  node: ImageNode
  defaultDraft: ImageGenerationDraft
  resultsExpanded: boolean
  promptSaved: boolean
  onAddPromptAsset: () => void
  onUpdate: (update: (node: ImageNode) => ImageNode, change?: 'settings') => void
  editor?: ImageEditor
  blurRadius: number
  onBlurRadiusChange: (radius: number) => void
  onFitImage: (toolbarClearance: number) => void
  onStartEditor: (mode: ImageEditor['mode'], result: ImageResult) => void
  onCloseEditor: () => void
  onSaveImageEdit: (blob: Blob, size: ImageSize) => boolean
  onStartGridSplit: () => void
  onSendGrid: (source: ImageSource, tiles: ImageGridTile[]) => boolean
  onGenerate: (model: ImageModelOption, settings: ImageBatchSettings, inputs: TextGenerationDraft) => void
}

interface TextSelectionProps extends SelectionProps {
  kind: 'text'
  node: MediaNode
  onDraft: (draft: TextGenerationDraft) => void
  onModel: (key: string) => void
  onGenerate: (model: ImageModelOption, draft: TextGenerationDraft, upstreamIds: ReadonlySet<string>) => void
}

const emptyTextDraft: TextGenerationDraft = { prompt: '', references: [] }

export function CanvasCardSelection(props: ImageSelectionProps | TextSelectionProps) {
  const { node, viewport, canvas, card, connectedReferences, onDisconnect, pickingReferences, onReferencePickingChange, status } = props
  const image = props.kind === 'image' ? props : undefined
  const mode = image?.editor?.mode
  const editing = mode !== undefined
  const annotating = mode === 'annotation'
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>()
  const [annotationColor, setAnnotationColor] = useState(defaultAnnotationColor)
  const annotationExpanded = annotating && annotationTool !== undefined
  const capability = image ? '生图' : '文本'
  const { assetStatus, onAddAsset, onDelete } = props
  const resultsExpanded = image?.resultsExpanded
  const overlay = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const editorToggle = useRef<HTMLButtonElement>(null)
  const editorEntry = useRef<HTMLButtonElement>(null)
  const composer = useRef<HTMLFormElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const tagPalette = useRef<HTMLDivElement>(null)
  const brushPalette = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const gridTrigger = useRef<HTMLButtonElement>(null)
  const toolbarWidthBeforeToggle = useRef<number | undefined>(undefined)
  const gridPreview = useRef<HTMLDivElement>(null)
  const gridActions = useRef<HTMLDivElement>(null)
  const restoreGridFocus = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [readingFiles, setReadingFiles] = useState(false)
  const id = useId()
  const [panel, setPanel] = useState<OpenPanel>()
  const tagOpen = panel?.name === 'tag'
  const brushPaletteOpen = panel?.name === 'brush-color'
  const activePopup = brushPaletteOpen ? brushPalette : tagOpen ? tagPalette : popup
  const [referencePreview, setReferencePreview] = useState<ReferencePreview>()
  const [notice, setNotice] = useState('')
  const [copying, setCopying] = useState(false)
  const [copyStatus, setCopyStatus] = useState<{ source: ImageSource; message: string }>()
  const [downloading, setDownloading] = useState(false)
  const [downloadFailure, setDownloadFailure] = useState<ImageSource>()
  const [grid, setGrid] = useState<{ source: ImageSource; size: ImageGridSize; focusPreview: boolean }>()
  const imageDraft = image && (currentImageDraft(image.node) ?? image.defaultDraft)
  const draft = imageDraft ?? (props.kind === 'text' ? props.node.textGeneration : undefined) ?? emptyTextDraft
  const models = useChannelModels(capability)
  const matches = imageDraft && models.filter((model) => imageDraft.modelChannelId
    ? model.channelId === imageDraft.modelChannelId && model.id === imageDraft.model
    : model.id === imageDraft.model || model.name === imageDraft.model)
  const selectedModel = props.kind === 'text'
    ? props.node.modelKey ? models.find(({ key }) => key === props.node.modelKey) : models[0]
    : !imageDraft?.model ? models[0] : matches?.length === 1 ? matches[0] : undefined
  const modelLabel = selectedModel?.name ?? (imageDraft?.modelName ? imageDraft.modelName + '（不可用）'
    : (models.length ? '选择' : '暂无') + capability + '模型')
  const totalPrice = imageGenerationPrice(selectedModel?.price, imageDraft?.count ?? '1')
  const priceDescription = totalPrice === undefined ? '暂无价格' : `预计总价 ${totalPrice} 元`
  const { label: ratio, width: ratioWidth, height: ratioHeight } = imageRatio(imageDraft?.ratio)
  const thinkingOptions = imageThinkingOptions(selectedModel)
  const geminiThinking = thinkingOptions.length > 0
  const detail = geminiThinking ? imageThinkingLevel(selectedModel, imageDraft?.thinkingLevel)
    : selectedModel?.nativeGemini ? '默认' : imageQualityLevel(selectedModel, imageDraft?.detail)
  const ratioEdge = Math.max(ratioWidth, ratioHeight)
  const activeBatch = image && activeImageBatch(image.node)
  const resultCount = activeBatch?.results.length ?? 0
  const legacyNotice = image?.resultsExpanded && !activeBatch?.settings
    ? '此旧批次未记录完整生成设置，面板沿用卡片草稿。' : ''
  const result = image && displayedImageResult(image.node)
  const original = result?.source
  const gridSplit = grid?.source === original ? grid : undefined
  const showComposer = !image?.node.uploadedSize && !gridSplit
  const copyMessage = copyStatus && copyStatus.source === original ? copyStatus.message : undefined
  const assetLabel = assetStatus === 'saved' ? '已加入资产' : assetStatus === 'saving' ? '正在加入资产' : '加入资产'
  const hasAssetContent = Boolean(props.kind === 'text' ? props.node.prompt.trim() : original)
  const canAddAsset = hasAssetContent && assetStatus !== 'saved' && assetStatus !== 'saving'
  const assetHint = hasAssetContent ? assetLabel : image ? '暂无图片可加入' : '暂无文本可加入'
  const downloadFailed = downloadFailure !== undefined && downloadFailure === original
  const originalLink = downloadFailed && typeof original === 'string' ? remoteImageUrl(original) : undefined
  const referenceOrder = draft.referenceOrder ?? []
  const positions = new Map(referenceOrder.map((key, index) => [key, index]))
  const references: ReferenceEntry[] = [
    ...connectedReferences.map((reference) => ({ reference, linked: true, key: 'upstream:' + reference.id })),
    ...draft.references.map((reference) => ({ reference, linked: false, key: 'uploaded:' + reference.id })),
  ].sort((a, b) => (positions.get(a.key) ?? positions.size) - (positions.get(b.key) ?? positions.size))
  const referenceKeys = references.map(({ key }) => key)
  const textReferences = references.flatMap(({ reference }) => reference.text === undefined ? [] : [reference.text.trim()])
  const generationPrompt = [draft.prompt.trim(), ...textReferences].filter(Boolean).join('\n\n')
  const canGenerate = Boolean(generationPrompt && selectedModel && !readingFiles && !status?.running)
  const recovery = status?.running ? status.recovery : undefined
  const hasRecoveryActions = Boolean(recovery)
  const referenceDrag = useReferenceDrag(referenceKeys, (key, target) => {
    const from = referenceKeys.indexOf(key)
    const to = referenceKeys.indexOf(target)
    if (from < 0 || to < 0 || from === to) return
    const order = [...referenceKeys]
    order.splice(from, 1)
    order.splice(to, 0, key)
    changeDraft({ referenceOrder: order })
  }, () => {
    setReferencePreview(undefined)
    setPanel(undefined)
  })
  const dragged = referenceDrag.preview
  const draggedReference = references.find(({ key }) => key === dragged?.key)?.reference
  const referenceCount = references.length
  const imageReferenceCount = referenceCount - textReferences.length
  const referenceLabel = referenceCount ? `参考图 ${imageReferenceCount} 张` : '参考图'
  const previewedReference = references.find(({ key }) => key === referencePreview?.key)?.reference
  const previewExists = Boolean(previewedReference)

  async function copy() {
    if (!original || copying) return
    setCopying(true)
    setCopyStatus(undefined)
    try {
      await copyOriginalImage(original)
      setCopyStatus({ source: original, message: '已复制原图' })
    } catch (error) {
      setCopyStatus({ source: original, message: error instanceof Error ? error.message : '无法复制原图' })
    } finally {
      setCopying(false)
    }
  }

  const copySelection = useEffectEvent((event: ClipboardEvent) => {
    const target = event.target
    if (!original || event.defaultPrevented || !(target instanceof HTMLElement) || !canvas.current?.contains(target) ||
        target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]') ||
        document.getSelection()?.isCollapsed === false || document.querySelector('dialog[open], #popover.is-open')) return
    event.preventDefault()
    void copy()
  })

  useEffect(() => {
    document.addEventListener('copy', copySelection)
    return () => document.removeEventListener('copy', copySelection)
  }, [])

  useEffect(() => {
    if (!copyStatus) return
    const timeout = window.setTimeout(() => setCopyStatus(undefined), 3000)
    return () => window.clearTimeout(timeout)
  }, [copyStatus])

  async function download() {
    if (!result || !original || downloading) return
    setDownloading(true)
    setDownloadFailure(undefined)
    try {
      await downloadOriginalImage(original, node.name ?? '图片', resultCount > 1 ? result.index + 1 : undefined)
    } catch {
      setDownloadFailure(original)
    } finally {
      setDownloading(false)
    }
  }

  function changeDraft(next: Partial<ImageGenerationDraft>, change?: 'settings') {
    setNotice('')
    if (props.kind === 'text') {
      props.onDraft({ ...draft, ...next })
      return
    }
    props.onUpdate((image) => {
      if (image.batchDraft) return { ...image, batchDraft: { ...image.batchDraft,
        settings: { ...image.batchDraft.settings, ...next } } }
      const generation = { ...(image.generation ?? props.defaultDraft), ...next }
      if (next.ratio === undefined) return { ...image, generation }
      const batches = imageResultBatches(image)
      const ratio = imageRatio(image.generation?.ratio).label
      // Old batches can still be waiting for image metadata when the draft changes.
      if (batches.length && (!image.resultBatches || batches.some((batch) => !batch.ratio))) {
        return {
          ...image, generation, results: undefined, resultIndex: undefined,
          resultBatches: batches.map((batch) => batch.ratio ? batch : { ...batch, ratio }),
        }
      }
      return { ...image, generation }
    }, change)
  }

  function addReferences(additions: ImageReference[]) {
    const references = new Map(draft.references.map((reference) => [reference.id, reference]))
    for (const reference of additions) references.set(reference.id, reference)
    changeDraft({ references: [...references.values()] })
  }

  function removeReference(referenceId: string) {
    changeDraft({ references: draft.references.filter(({ id }) => id !== referenceId) })
  }

  function hideReferencePreview(key: string) {
    setReferencePreview((current) => current?.key === key ? undefined : current)
  }

  function removeReferenceEntry({ reference, linked, key }: ReferenceEntry) {
    hideReferencePreview(key)
    if (linked) onDisconnect(reference.id)
    else removeReference(reference.id)
  }

  // Read the current draft after file I/O, without overwriting intervening text edits.
  const pendingUpload = useRef(addReferences)
  const recalledEdges = image?.node.batchDraft?.connectionsAtRecall
  const uploadContext = useRef(recalledEdges)
  useLayoutEffect(() => {
    pendingUpload.current = addReferences
    uploadContext.current = recalledEdges
  })

  async function uploadReferences(files: File[]) {
    if (!files.length || readingFiles) return
    setReadingFiles(true)
    setNotice('正在读取参考图…')
    try {
      const images = await Promise.all(files.map(file => referenceBitmap(file).catch(() => undefined)))
      if (!fileInput.current) return
      if (uploadContext.current !== recalledEdges) {
        setNotice('已切换批次，请重新选择参考图。')
        return
      }
      const added = images.flatMap((blob, index) => {
        if (!blob) return []
        const source = localImage(blob)
        return [{ id: source.id, name: files[index].name, source }]
      })
      if (added.length) pendingUpload.current(added)
      const skipped = files.length - added.length
      setNotice(skipped ? '已跳过 ' + skipped + ' 个文件，请选择 PNG、JPEG、WebP 等位图。' : '')
    } finally {
      setReadingFiles(false)
    }
  }

  function open(name: Panel, event: MouseEvent<HTMLButtonElement>) {
    const anchor = event.currentTarget
    setReferencePreview(undefined)
    if (pickingReferences) onReferencePickingChange(false)
    setPanel((previous) => previous?.name === name ? undefined : { name, anchor })
  }

  function close() {
    panel?.anchor.focus({ preventScroll: true })
    setPanel(undefined)
  }

  function chooseGrid(size: ImageGridSize, focusPreview: boolean) {
    if (!original) return
    image?.onStartGridSplit()
    setPanel(undefined)
    setGrid({ source: original, size, focusPreview })
  }

  function cancelGrid() {
    restoreGridFocus.current = true
    setGrid(undefined)
  }

  function fitImage() {
    if (!image || !toolbar.current || !result) return
    setPanel(undefined)
    setReferencePreview(undefined)
    if (pickingReferences) onReferencePickingChange(false)
    image.onFitImage(toolbar.current.offsetHeight + cardOverlayGap + imageCardLabelHeight + imageCardLabelGap)
  }

  function toggleEditor(event: MouseEvent<HTMLButtonElement>, next: ImageEditor['mode']) {
    if (!image || !toolbar.current) return
    toolbarWidthBeforeToggle.current = toolbar.current.getBoundingClientRect().width
    setAnnotationTool(undefined)
    editorToggle.current?.focus({ preventScroll: true })
    if (editing) {
      setPanel(undefined)
      image.onCloseEditor()
      return
    }
    if (result) {
      if (next === 'annotation') setAnnotationColor(defaultAnnotationColor)
      editorEntry.current = event.currentTarget
      image.onStartEditor(next, result)
      fitImage()
    }
  }

  function selectAnnotationTool(tool: AnnotationTool) {
    if (!annotationExpanded) toolbarWidthBeforeToggle.current = toolbar.current?.getBoundingClientRect().width
    setAnnotationTool(tool)
  }

  useEffect(() => {
    if (!panel) return
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !activePopup.current?.contains(event.target) && !panel?.anchor.contains(event.target)) setPanel(undefined)
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || document.querySelector('dialog[open], #popover.is-open')) return
      event.preventDefault()
      event.stopPropagation()
      panel?.anchor.focus({ preventScroll: true })
      setPanel(undefined)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [panel, activePopup])

  useEffect(() => {
    if (!gridSplit) return
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open], #popover.is-open')) return
      event.preventDefault()
      event.stopPropagation()
      cancelGrid()
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [gridSplit])

  useLayoutEffect(() => {
    if (grid && !gridSplit) setGrid(undefined)
    if (!gridSplit && restoreGridFocus.current) {
      restoreGridFocus.current = false
      gridTrigger.current?.focus({ preventScroll: true })
    }
  }, [grid, gridSplit])

  useLayoutEffect(() => {
    if (referencePreview && !previewExists) setReferencePreview(undefined)
    if (panel?.name === 'reference' && referenceCount > 0) setPanel(undefined)
  }, [referencePreview, previewExists, panel, referenceCount])

  useLayoutEffect(() => {
    const tools = toolbar.current
    const from = toolbarWidthBeforeToggle.current
    toolbarWidthBeforeToggle.current = undefined
    if (!tools || from === undefined) return
    function finishSwitch() {
      if (tools) delete tools.dataset.switching
      if (!editing && document.activeElement === editorToggle.current) editorEntry.current?.focus({ preventScroll: true })
    }
    if (reduceMotion()) {
      finishSwitch()
      return
    }

    // The active row sets the natural width. On reversal, start at the width the user saw.
    const to = tools.getBoundingClientRect().width
    tools.dataset.switching = ''
    const motion = tools.animate([{ width: px(from) }, { width: px(to) }], {
      duration: editing ? 240 : 180,
      easing: 'cubic-bezier(.25, .65, .3, 1)',
    })
    motion.onfinish = finishSwitch
    return () => {
      motion.onfinish = null
      motion.cancel()
      delete tools.dataset.switching
    }
  }, [mode, annotationExpanded])

  const reposition = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    const surface = canvas.current
    const selected = card.current
    const layer = overlay.current
    const tools = toolbar.current
    const form = composer.current
    const previewElement = preview.current
    const previewImage = previewElement?.querySelector('img')
    if (!surface || !selected || !layer) return
    const imageLabel = selected.querySelector('.canvas-image-label')
    const menu = activePopup.current
    const gridElement = gridPreview.current
    const actions = gridActions.current
    const imageBody = gridElement && selected.querySelector('.canvas-image-placeholder')
    const followImage = props.kind === 'image' && !editing
    const topbar = editing || tagOpen ? surface.closest('.frame')?.querySelector('.topbar') : null

    function position() {
      if (!surface || !selected || !layer) return
      const gap = cardOverlayGap
      const viewportBounds = surface.getBoundingClientRect()
      const bounds = selected.getBoundingClientRect()
      const { width, height } = viewportBounds
      const center = (bounds.left + bounds.right) / 2 - viewportBounds.left
      const top = bounds.top - viewportBounds.top
      const bottom = bounds.bottom - viewportBounds.top
      const topInset = topbar ? Math.max(0, topbar.getBoundingClientRect().bottom - viewportBounds.top) : 0
      const imageOffscreen = followImage && !intersectsViewport(bounds, viewportBounds)
      if (tools) {
        const labelTop = imageLabel ? imageLabel.getBoundingClientRect().top - viewportBounds.top : top
        const toolbarTop = labelTop - tools.offsetHeight - gap
        tools.style.visibility = imageOffscreen ? 'hidden' : ''
        if (editing) {
          const sideInset = Math.min(width / 2, tools.offsetWidth / 2 + gap)
          const lastTop = Math.max(gap, height - tools.offsetHeight - gap)
          tools.style.left = px(clamp(center, sideInset, width - sideInset))
          tools.style.top = px(clamp(toolbarTop, Math.min(topInset + gap, lastTop), lastTop))
        } else {
          tools.style.left = px(center)
          tools.style.top = px(toolbarTop)
        }
      }

      if (gridElement && actions && imageBody) {
        const image = imageBody.getBoundingClientRect()
        const imageTop = image.top - viewportBounds.top
        const imageBottom = image.bottom - viewportBounds.top
        const above = imageBottom + gap + actions.offsetHeight > height && imageTop >= gap + actions.offsetHeight
        gridElement.style.left = px(image.left - viewportBounds.left)
        gridElement.style.top = px(imageTop)
        gridElement.style.width = px(image.width)
        gridElement.style.height = px(image.height)
        // Percentage translations follow the bar's animated width and keep it inside the viewport.
        actions.style.left = px(gap)
        actions.style.translate = `clamp(0px, calc(${px(center - gap)} - 50%), calc(${px(width - gap * 2)} - 100%)) 0`
        actions.style.top = px(above ? imageTop - gap - actions.offsetHeight : imageBottom + gap)
        actions.style.visibility = intersectsViewport(image, viewportBounds) ? '' : 'hidden'
      }

      if (form) {
        const formWidth = Math.min(710, width - gap * 2)
        const batches = selected.querySelector('.canvas-result-batches')?.getBoundingClientRect()
        const controlsBottom = batches ? batches.bottom - viewportBounds.top : bottom
        form.style.width = px(formWidth)
        const left = center - formWidth / 2
        const formTop = Math.max(bottom + gap, controlsBottom + 2)
        const keepVisible = hasRecoveryActions && !imageOffscreen
        form.style.left = px(keepVisible ? clamp(left, gap, width - formWidth - gap) : left)
        form.style.top = px(keepVisible ? clamp(formTop, gap, height - form.offsetHeight - gap) : formTop)
      }

      if (previewElement && previewImage && referencePreview) {
        const ready = previewImage.complete && previewImage.naturalWidth > 0 && previewImage.naturalHeight > 0
        const anchor = referencePreview.anchor.getBoundingClientRect()
        previewElement.style.visibility = ready && intersectsViewport(anchor, viewportBounds) ? '' : 'hidden'
        const aspectRatio = ready ? previewImage.naturalWidth / previewImage.naturalHeight : 1
        const maxHeight = Math.min(referencePreviewHeight, (width - gap * 2) / aspectRatio)
        const top = anchor.top - viewportBounds.top
        const bottom = anchor.bottom - viewportBounds.top
        const roomAbove = top - gap * 2
        const roomBelow = height - bottom - gap * 2
        const above = roomAbove >= maxHeight || roomAbove >= roomBelow
        const previewHeight = Math.max(0, Math.min(maxHeight, above ? roomAbove : roomBelow))
        const previewWidth = previewHeight * aspectRatio
        const center = (anchor.left + anchor.right) / 2 - viewportBounds.left
        previewElement.style.height = px(previewHeight)
        previewElement.style.width = px(previewWidth)
        previewElement.style.left = px(clamp(center - previewWidth / 2, gap, width - previewWidth - gap))
        previewElement.style.top = px(above ? top - gap - previewHeight : bottom + gap)
      }

      if (!menu || !panel) return
      const anchor = panel.anchor.getBoundingClientRect()
      const slot = brushPaletteOpen ? panel.anchor.closest('.canvas-card-tool-slot') : null
      const visible = !(imageOffscreen && tools?.contains(panel.anchor))
        && intersectsViewport(anchor, viewportBounds)
        && (!slot || intersectsViewport(anchor, slot.getBoundingClientRect()))
      menu.style.visibility = visible ? '' : 'hidden'
      if (!visible) return
      const verticalAnchor = brushPaletteOpen && tools ? tools.getBoundingClientRect() : anchor
      const start = verticalAnchor.top - viewportBounds.top
      const end = verticalAnchor.bottom - viewportBounds.top
      const gridOpen = panel.name === 'grid'
      const menuGap = brushPaletteOpen ? 0 : tagOpen || gridOpen ? 9 : gap
      const roomAbove = start - (tagOpen || editing ? topInset : 0) - gap - menuGap
      const roomBelow = height - end - gap - menuGap
      const menuHeight = menu.scrollHeight
      const upper = (tagOpen && roomAbove >= menuHeight) || (roomBelow < menuHeight && roomAbove > roomBelow)
      if (tagOpen || brushPaletteOpen) menu.dataset.side = upper ? 'above' : 'below'
      menu.style.maxHeight = px(Math.max(0, upper ? roomAbove : roomBelow))
      menu.style.top = px(upper ? start - menuGap - menu.offsetHeight : end + menuGap)
      const left = anchor.left - viewportBounds.left + (tagOpen || gridOpen || brushPaletteOpen ? (anchor.width - menu.offsetWidth) / 2 : 0)
      menu.style.left = px(clamp(left, gap, width - menu.offsetWidth - gap))
    }

    reposition.current = position
    // ResizeObserver does not report the card's scale animation.
    const entry = selected.getAnimations().find((animation) =>
      animation instanceof CSSAnimation && animation.animationName === 'canvas-image-enter')
    let entryFrame: number | undefined
    function followEntry() {
      position()
      if (entry?.playState === 'running') entryFrame = requestAnimationFrame(followEntry)
    }
    if (entry) entryFrame = requestAnimationFrame(followEntry)

    const observer = new ResizeObserver(position)
    observer.observe(surface)
    observer.observe(selected)
    if (tools) observer.observe(tools)
    if (imageBody) observer.observe(imageBody)
    if (form) observer.observe(form)
    if (menu) observer.observe(menu)
    previewImage?.addEventListener('load', position)
    layer.addEventListener('animationend', position)
    if (brushPaletteOpen) tools?.addEventListener('scroll', position, true)
    return () => {
      reposition.current = undefined
      if (entryFrame !== undefined) cancelAnimationFrame(entryFrame)
      observer.disconnect()
      previewImage?.removeEventListener('load', position)
      layer.removeEventListener('animationend', position)
      if (brushPaletteOpen) tools?.removeEventListener('scroll', position, true)
    }
  }, [canvas, card, panel, activePopup, tagOpen, brushPaletteOpen, props.kind, editing, ratio, showComposer, hasRecoveryActions, resultsExpanded, referencePreview, previewedReference?.source, gridSplit])

  // Follow the card without re-registering observers and animation listeners on every camera tick.
  useLayoutEffect(() => { reposition.current?.() }, [canvas, card, node.x, node.y, viewport, panel, activePopup,
    tagOpen, brushPaletteOpen, props.kind, editing, ratio, showComposer, hasRecoveryActions, resultsExpanded,
    referencePreview, previewedReference?.source, gridSplit])

  useLayoutEffect(() => {
    if (!panel) return
    const menu = activePopup.current
    const control = panel.name === 'model' || panel.name === 'brush-color'
      ? menu?.querySelector<HTMLElement>('[aria-selected="true"]') ?? menu?.querySelector<HTMLElement>('[role="option"]')
      : menu?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? menu?.querySelector<HTMLElement>('button:not(:disabled)')
    control?.focus({ preventScroll: true })
    if (panel.name === 'model') control?.scrollIntoView({ block: 'nearest' })
  }, [panel, activePopup])

  function expanded(name: Panel) {
    const open = panel?.name === name
    const panelId = name === 'tag' || name === 'brush-color' ? `${id}-${name}` : id
    return { 'aria-expanded': open, 'aria-controls': open ? panelId : undefined }
  }

  return <div className="canvas-card-ui" ref={overlay} data-grid-splitting={Boolean(gridSplit) || undefined}
    style={gridSplit ? { '--canvas-node-scale': props.nodeScale } as CustomStyle : undefined}>
    <div className="canvas-card-tools" ref={toolbar} role="group" data-image-tools={image ? '' : undefined} data-image-editor={mode}
      data-annotation-expanded={annotationExpanded || undefined}
      aria-label={annotating ? '标注工具栏' : mode === 'blur' ? '高斯模糊工具栏' : image ? '图片操作' : '文本操作'} inert={Boolean(gridSplit)}>
      {image && <button type="button" ref={editorToggle} className="canvas-annotation-toggle" aria-label={annotating ? '关闭标注' : mode === 'blur' ? '关闭高斯模糊' : '标注'}
        disabled={!editing && !original} onClick={(event) => toggleEditor(event, 'annotation')}>
        <img className="canvas-annotation-entry-icon" src={annotationIcon} alt="" />
        <img className="canvas-annotation-close-icon" src={annotationCloseIcon} alt="" />
        {!editing && <span aria-hidden="true">标注</span>}
      </button>}
      <div className="canvas-card-tool-slot">
        {image && <div className="canvas-card-tool-row canvas-editor-actions" inert={!annotating}>
          <span className="canvas-annotation-divider" aria-hidden="true" />
          {annotationTools.map(({ label, icon }) => <button key={label} type="button" className="canvas-annotation-tool"
            aria-label={label} aria-pressed={annotationTool === label} onClick={() => selectAnnotationTool(label)}>
            <img src={icon} alt="" /><span aria-hidden="true">{label}</span>
          </button>)}
          {annotationExpanded && image.editor && <CanvasImageAnnotation card={card} tool={annotationTool}
            color={annotationColor} colorControl={<button type="button" className="canvas-annotation-color" aria-label="颜色"
              aria-haspopup="listbox" {...expanded('brush-color')} style={{ backgroundColor: annotationColor }}
              onClick={(event) => open('brush-color', event)} />}
            source={image.editor.result.source} onSave={image.onSaveImageEdit} />}
        </div>}
        {image && <div className="canvas-card-tool-row canvas-editor-actions" inert={mode !== 'blur'}>
          <CanvasImageBlur card={card} source={mode === 'blur' ? image.editor?.result.source : undefined}
            radius={image.blurRadius} onRadiusChange={image.onBlurRadiusChange} onSave={image.onSaveImageEdit} />
        </div>}
        <div className="canvas-card-tool-row canvas-card-actions" inert={editing}>
          {image && <>
            <button type="button" ref={gridTrigger} className="canvas-card-grid" aria-label="宫格切分" disabled={!original}
              {...expanded('grid')} onClick={(event) => open('grid', event)}>
              <img src={gridSplitIcon} alt="" /><span aria-hidden="true">宫格切分</span>
            </button>
            <button type="button" aria-label="高斯模糊" disabled={!original} onClick={(event) => toggleEditor(event, 'blur')}>
              <img src={blurOutlineIcon} className="canvas-card-blur-outline" alt="" />
              <img src={blurDotsIcon} className="canvas-card-blur-dots" alt="" />
              <span aria-hidden="true">高斯模糊</span>
            </button>
            <img src={divider} className="canvas-card-divider canvas-card-divider-before-tag" alt="" />
            <button type="button" aria-label="标签" {...expanded('tag')} data-assigned={image.node.tagColor ? '' : undefined}
              onClick={(event) => open('tag', event)}><img src={tagIcon} alt="" /><span aria-hidden="true">标签</span></button>
            <img src={divider} className="canvas-card-divider canvas-card-divider-after-tag" alt="" />
          </>}
          <button type="button" className="canvas-card-add-asset" aria-label={assetLabel} aria-disabled={!canAddAsset}
            aria-busy={assetStatus === 'saving' || undefined} data-assigned={assetStatus === 'saved' ? '' : undefined}
            onClick={() => { if (canAddAsset) onAddAsset() }}>
            <img src={addAssetIcon} alt="" /><span aria-hidden="true">{assetHint}</span>
          </button>
          {image && <>
            <button type="button" className="canvas-card-download" aria-label="下载图片" aria-disabled={!original || downloading}
              aria-busy={downloading || undefined} onClick={download}>
              <img src={downloadIcon} alt="" />
              <span aria-hidden="true">{downloading ? '正在下载' : original ? '下载原图' : '暂无原图'}</span>
            </button>
            <button type="button" aria-label="放大当前图片" disabled>
              <img src={enlargeIcon} alt="" /><span aria-hidden="true">放大当前图片</span>
            </button>
          </>}
          <button type="button" className="canvas-card-delete" aria-label="删除卡片" aria-keyshortcuts="Backspace Delete" onClick={onDelete}>
            <img src={trashIcon} width={20} height={20} alt="" /><span aria-hidden="true">删除卡片</span>
          </button>
        </div>
      </div>
      {!editing && (copyMessage || downloadFailed || assetStatus === 'failed') && <div className="canvas-download-notice" role="status">
        {copyMessage || <>
          {assetStatus === 'failed' && '无法读取原图，请重试加入资产'}
          {downloadFailed && <>无法下载原图{originalLink && <a href={originalLink} target="_blank" rel="noreferrer">打开原图</a>}</>}
        </>}
      </div>}
    </div>
    {gridSplit && image && <ImageGridPreview source={gridSplit.source} sourceSize={result?.size} size={gridSplit.size} focusPreview={gridSplit.focusPreview}
      grid={gridPreview} actions={gridActions} onCancel={cancelGrid}
      onSend={(tiles) => image.onSendGrid(gridSplit.source, tiles)} />}
    {showComposer && <form ref={composer} className="canvas-image-composer" inert={editing} aria-label={image ? '图片生成' : '文本生成'} onSubmit={(event) => {
      event.preventDefault()
      if (canGenerate && selectedModel) {
        setNotice('')
        setPanel(undefined)
        if (pickingReferences) onReferencePickingChange(false)
        const upstreamReferences = references
          .filter(({ linked, reference }) => linked && (reference.source || reference.text?.trim()))
          .map(({ reference }) => reference)
        const submission = {
          prompt: generationPrompt,
          references: references.flatMap(({ reference: { id, name, source } }) => source ? [{ id, name, source }] : []),
        }
        if (props.kind === 'text') props.onGenerate(selectedModel, submission, new Set(upstreamReferences.map(({ id }) => id)))
        else if (imageDraft) props.onGenerate(selectedModel, {
          ...imageDraft, model: selectedModel.id, modelChannelId: selectedModel.channelId, modelName: selectedModel.name,
          upstreamReferences, referenceOrder: referenceKeys,
        }, submission)
      }
    }}>
      <div className="canvas-card-references">
        <button type="button" className="canvas-reference-add" aria-label="添加上游参考" aria-pressed={pickingReferences}
          title="在画布点选图片或文本卡片" onClick={() => {
            setPanel(undefined)
            onReferencePickingChange(!pickingReferences)
          }}><img src={addReferenceIcon} alt="" /></button>
        {referenceCount > 0 && <img src={divider} className="canvas-card-divider" alt="" />}
        <div className="canvas-reference-summary">
          {referenceCount ? <div ref={referenceDrag.strip} className={dragged ? 'canvas-reference-strip is-sorting' : 'canvas-reference-strip'}
            onScroll={() => setReferencePreview(undefined)}>
            {references.map((entry, index) => {
              const { reference, key } = entry
              const offset = referenceOffset(index, dragged)
              return <div className="canvas-reference-tile" key={key} data-reference-key={key}
                data-dragging={key === dragged?.key ? '' : undefined}
                style={offset ? { transform: `translateX(${offset}px)` } : undefined}
                onPointerEnter={(event) => {
                  if (event.pointerType !== 'touch' && !panel && !dragged) {
                    setReferencePreview({ key, anchor: event.currentTarget })
                  }
                }} onPointerLeave={(event) => {
                  if (!event.currentTarget.querySelector(':focus-visible')) hideReferencePreview(key)
                }} onFocus={(event) => {
                  if (event.target.matches(':focus-visible') && !panel && !dragged) {
                    setReferencePreview({ key, anchor: event.currentTarget })
                  }
                }} onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) {
                    hideReferencePreview(key)
                  }
                }}>
                <span className="canvas-reference-handle" role="img" tabIndex={0}
                  aria-label={reference.text !== undefined ? `参考文本「${reference.name}」`
                    : reference.source ? reference.name : `${reference.name}（暂无图片）`}
                  title={reference.text === undefined ? undefined : reference.text.trim() || '暂无文本'}
                  onPointerDown={(event) => referenceDrag.start(event, key)} onPointerMove={referenceDrag.move}
                  onPointerUp={(event) => referenceDrag.finish(event, true)}
                  onPointerCancel={(event) => referenceDrag.finish(event)} onLostPointerCapture={(event) => referenceDrag.finish(event)}>
                  <ReferenceThumbnail reference={reference} />
                </span>
                <button type="button" className="canvas-reference-remove"
                  aria-label={`移除${reference.text === undefined ? '参考图' : '参考文本'}「${reference.name}」`}
                  onClick={(event) => {
                    if (event.detail === 0) composer.current?.querySelector<HTMLButtonElement>('.canvas-reference-add')?.focus({ preventScroll: true })
                    removeReferenceEntry(entry)
                  }}><img src={removeReferenceIcon} width={16} height={16} alt="" /></button>
              </div>
            })}
          </div> : <button type="button" className="canvas-reference-upload" aria-label="上传参考图"
            {...expanded('reference')} onClick={(event) => open('reference', event)}>上传</button>}
          <span className="canvas-reference-label">{referenceLabel}</span>
        </div>
      </div>
      <textarea aria-label="提示词" className="canvas-image-prompt" placeholder={isNanoBanana3(selectedModel?.id)
        ? '描述要生成的图片，或输入 /拆层 提取全部图层' : '描述任何你想要生成的内容'}
        value={draft.prompt} onChange={(event) => changeDraft({ prompt: event.currentTarget.value })}
        onKeyDown={(event) => {
          if (!image || event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
              event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (!event.repeat && canGenerate) event.currentTarget.form?.requestSubmit()
        }} />
      <div className="canvas-composer-notice" role="status">{pickingReferences ? '点选上游卡片 · Esc 退出'
        : recovery ? <span className="canvas-recovery-actions">
          <span>{status?.message}</span>
          {recovery.resume && <button type="button" onClick={recovery.resume} title={recovery.resumeTitle ?? '按原来的设置提交剩余图片，可能产生费用'}>{recovery.resumeLabel ?? '继续生成'}</button>}
          <button type="button" onClick={recovery.stop} title="停止本地查询，已提交的渠道任务仍可能执行并计费">结束等待</button>
        </span> : notice || status?.message || (props.kind === 'image' && props.node.generationNotice) || legacyNotice}</div>
      <div className="canvas-composer-footer">
        <div className="canvas-composer-choices">
          <button type="button" className="canvas-model-trigger" aria-label={capability + '模型 · ' + modelLabel} aria-haspopup="listbox"
            title={selectedModel ? `${selectedModel.name} · ${selectedModel.channelName}` : undefined}
            {...expanded('model')} onClick={(event) => open('model', event)}>
            {selectedModel && <ModelIcon protocol={selectedModel.protocol} />}<span>{modelLabel}</span>
          </button>
          {imageDraft && <>
          <img src={divider} className="canvas-card-divider" alt="" />
          <button type="button" className="canvas-parameters-trigger" aria-label={'生图设置 · ' + [ratio, imageDraft.resolution, detail, imageDraft.count + ' 张'].join(' · ')}
            {...expanded('parameters')} onClick={(event) => open('parameters', event)}>
            <span className="canvas-parameter-ratio" aria-hidden="true">
              <span style={{ width: `${100 * ratioWidth / ratioEdge}%`, height: `${100 * ratioHeight / ratioEdge}%` }} />
            </span>
            {ratio}<img src={paramDot} alt="" />{imageDraft.resolution}<img src={paramDot} alt="" />{detail}<img src={paramDot} alt="" />{imageDraft.count} 张
          </button>
          </>}
          {image && draft.prompt.trim() && <button type="button" className="canvas-save-prompt"
            aria-label={image.promptSaved ? '已收藏提示词' : '收藏提示词'} title={image.promptSaved ? '已收藏提示词' : '收藏提示词'}
            aria-disabled={image.promptSaved} onClick={() => { if (!image.promptSaved) image.onAddPromptAsset() }}>
            <img src={addAssetIcon} alt="" width="18" height="18" />
          </button>}
        </div>
        <button type="submit" className="canvas-generate" aria-label={image ? '生成图片' : '生成文本'} aria-description={priceDescription}
          title={priceDescription} disabled={!canGenerate}>
          {canGenerate && <span className="canvas-generate-glow" aria-hidden="true" />}
          <img src={canGenerate ? generateReady : generateMuted} alt="" />
          <span className="canvas-generate-price">{totalPrice ?? '—'}</span>
          <span className="canvas-generate-arrow"><img src={generateArrow} alt="" /></span>
        </button>
      </div>
    </form>}
    {dragged && draggedReference && <div className="canvas-reference-drag-preview" aria-hidden="true"
      style={{ left: px(dragged.point.x), top: px(dragged.point.y) }}>
      <ReferenceThumbnail reference={draggedReference} />
    </div>}
    {showComposer && !panel && !dragged && previewedReference?.source && <div ref={preview} className="canvas-reference-preview" aria-hidden="true">
      <WorkspaceImage source={previewedReference.source} alt="" draggable={false} referrerPolicy="no-referrer" />
      <span>{previewedReference.name}</span>
    </div>}
    {showComposer && <input ref={fileInput} type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.heic,.heif" disabled={readingFiles} multiple hidden onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      void uploadReferences(files)
    }} />}
    {image && <div ref={tagPalette} id={`${id}-tag`} className="canvas-card-popover is-tag" role="group" aria-label="标签"
      data-open={tagOpen || undefined} inert={!tagOpen}>
      {imageCardTags.map((tag) => <button type="button" key={tag.id}
        aria-label={tag.label} aria-pressed={image.node.tagColor === tag.id} style={{ backgroundColor: tag.color }}
        onClick={() => {
          image.onUpdate((image) => ({ ...image, tagColor: image.tagColor === tag.id ? undefined : tag.id }))
          close()
        }} />)}
    </div>}
    {image && <div ref={brushPalette} id={`${id}-brush-color`} className="canvas-card-popover is-brush-color"
      role="listbox" aria-label="颜色选择" aria-hidden={!brushPaletteOpen || undefined} onKeyDown={navigateOptions}
      data-open={brushPaletteOpen || undefined} inert={!brushPaletteOpen}>
      {annotationColors.map(({ label, value }) => <button key={value} type="button" role="option"
        aria-label={label} aria-selected={annotationColor === value} style={{ backgroundColor: value }}
        onClick={() => setAnnotationColor(value)} />)}
    </div>}
    {panel && !tagOpen && !brushPaletteOpen && <div ref={popup} className={'canvas-card-popover is-' + panel.name}
      id={panel.name === 'model' ? undefined : id} role={panel.name === 'model' ? undefined : 'group'}
      aria-label={panel.name === 'parameters' ? '生图设置' : panel.anchor.getAttribute('aria-label') ?? undefined}>
      {panel.name === 'grid' && <ImageGridPicker size={result?.size} onChoose={chooseGrid} />}
      {panel.name === 'model' && <ModelList id={id} capability={capability} models={models} selected={selectedModel?.key} choose={(model) => {
        if (props.kind === 'text') props.onModel(model.key)
        else if (model.key !== selectedModel?.key) changeDraft({
          model: model.id, modelChannelId: model.channelId, modelName: model.name,
          ...(imageQualityLevel(model) === '自动' && imageQualityLevel(selectedModel) !== '自动' ? { detail: '自动' } : {}),
          ...(imageDraft?.resolution === '8K' && !isNanoBanana3(model.id) ? { resolution: '自动' } : {}),
        }, 'settings')
        close()
      }} />}
      {panel.name === 'parameters' && imageDraft && parameterGroups(selectedModel).map(group => {
        if ('hidden' in group && group.hidden) return null
        const { field, label, options } = group
        const geminiThinkingGroup = field === 'detail' && geminiThinking
        const setting = geminiThinkingGroup ? 'thinkingLevel' : field
        const value = field === 'ratio' ? ratio : field === 'detail' ? detail
          : field === 'complexity' ? imageComplexityLevel(imageDraft.complexity) : imageDraft[field] ?? '自动'
        return <div key={field} className="canvas-param-group">
          <p>{label}</p>
          {field === 'detail' && selectedModel?.nativeGemini && !geminiThinkingGroup ? <p className="canvas-param-note">此模型使用自动精细度</p>
            : geminiThinkingGroup && thinkingOptions.length === 1 ? <p className="canvas-param-note">此模型的思考级别固定为{detail}</p>
            : <CanvasParameterSegments field={setting} label={label} value={value} options={options}
                onChange={(next) => { if (next !== value) changeDraft({ [setting]: next }, 'settings') }} />}
        </div>
      })}
      {panel.name === 'reference' && <div className="canvas-card-popup-list">
        <button type="button" onClick={() => fileInput.current?.click()}>上传参考图</button>
        {exampleReference && !draft.references.some(({ id }) => id === exampleReference.id) && <button type="button" onClick={() => {
          addReferences([exampleReference])
          close()
        }}><span className="canvas-reference-thumb"><img src={exampleReference.source} alt="" /></span>{exampleReference.name}</button>}
      </div>}
    </div>}
  </div>
}
