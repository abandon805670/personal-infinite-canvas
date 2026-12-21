import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import type { AssetCategory, AssetCollection, AssetPreview, LibraryAsset } from './assetLibraryData'
import { copyOriginalImage } from './imageClipboard'
import { downloadOriginalImage } from './imageDownload'
import {
  acquireLocalImageUrl,
  hasReadableImageTransfer,
  releaseLocalImageUrl,
  transferredImages,
  WorkspaceImage,
} from './WorkspaceImage'
import './asset-library.css'

export interface AssetLibraryProps {
  collection: AssetCollection
  category: AssetCategory
  onCategory: (category: AssetCategory) => void
  onPreview?: (asset: AssetPreview) => void
  onImportImages: (files: File[]) => Promise<number> | void
  onCreatePrompt: (name: string, content: string) => void
  onUpdatePrompt: (id: string, name: string, content: string) => void
  onDeleteAsset: (asset: LibraryAsset) => void
}

type ImageAssetItem = Extract<LibraryAsset, { type: 'image' }>
type PromptAssetItem = Extract<LibraryAsset, { type: 'prompt' }>

type DialogState =
  | { kind: 'viewer'; assetId: string }
  | { kind: 'reader'; assetId: string }
  | { kind: 'write'; assetId?: string }
  | { kind: 'delete'; asset: LibraryAsset }

const CATEGORY_OPTIONS: readonly { value: AssetCategory; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'image', label: '照片' },
  { value: 'prompt', label: '提示词' },
]

const SEARCH_EXIT_FALLBACK_MS = 280

const PRESET_STYLES = ['3D 渲染', 'IP 角色', '毛玻璃', 'OC 渲染器', '产品光影', '建筑光影']
const RECENT_STORAGE_KEY = 'studio.recent'

const ICON_PATHS = {
  plus: 'M12 3V21M3 12H21',
  x: 'M6 6 18 18M6 18 18 6',
  search: 'M17.5 10.5a7.5 7.5 0 1 0-15 0a7.5 7.5 0 1 0 15 0M16 16 21 21',
  photo: 'M5 3H19Q21 3 21 5V19Q21 21 19 21H5Q3 21 3 19V5Q3 3 5 3ZM3 17 9 11 14 16 17 13 21 17M13 8a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0',
  note: 'M8 2H16Q20 2 20 6V18Q20 22 16 22H8Q4 22 4 18V6Q4 2 8 2ZM8 8H16M8 12H16M8 16H13',
  back: 'M20 12H4M11 5 4 12 11 19',
  copy: 'M7 15H5Q3 15 3 13V5Q3 3 5 3H13Q15 3 15 5V7M11 9H19Q21 9 21 11V19Q21 21 19 21H11Q9 21 9 19V11Q9 9 11 9Z',
  check: 'm4 13 5 5L20 6',
  clock: 'M21 12a9 9 0 1 0-18 0a9 9 0 1 0 18 0M12 7V12L15 14',
  cube: 'M12 2 21 7V17L12 22 3 17V7ZM3 7 12 12 21 7M12 12V22M7.5 4.5 16.5 9.5',
  next: 'm9 5 7 7-7 7',
  save: 'M12 3V15M7 10 12 15 17 10M4 15V20H20V15',
  expand: 'M9 3H3V9M15 3H21V9M3 15V21H9M15 21H21V15',
  trash: 'M4 7H20M9 7V4H15V7M7 7L8 20H16L17 7',
} as const

type IconName = keyof typeof ICON_PATHS

function Icon({ name }: { name: IconName }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={ICON_PATHS[name]} />
  </svg>
}

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, '')

function readRecentSearches(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) ?? 'null')
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed.slice(0, 5)
  } catch { /* Ignore storage errors. */ }
  return []
}

function saveRecentSearches(items: string[]) {
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(items))
  } catch { /* Ignore storage errors. */ }
}

function imageCategoryLabel(asset: ImageAssetItem) {
  return asset.cat || (asset.project === '本地上传' ? '本地照片' : asset.project || '照片')
}

function promptGroupLabel(asset: PromptAssetItem) {
  return asset.group || asset.project || '我的创作'
}

function searchableWords(asset: LibraryAsset) {
  if (asset.type === 'prompt') {
    return [asset.name, promptGroupLabel(asset), ...(asset.tags ?? []), asset.content].join(' ')
  }
  return [asset.name, imageCategoryLabel(asset), asset.dimensions ?? '', ...(asset.tags ?? [])].join(' ')
}

function isSubjectAsset(asset: LibraryAsset) {
  const fields = asset.type === 'prompt'
    ? [asset.name, promptGroupLabel(asset), ...(asset.tags ?? []), asset.content]
    : [asset.name, imageCategoryLabel(asset), ...(asset.tags ?? [])]
  return fields.some((field) => field && /3D|角色/i.test(field))
}

function promptCharCount(text: string) {
  return `${[...text.replace(/\s/g, '')].length} 字`
}

function renderHighlighted(text: string, query: string): ReactNode {
  const normalized = norm(query)
  if (!normalized) return text
  const chars = [...normalized].map((ch) => ch.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))
  const regex = new RegExp(chars.join('\\s*'), 'ig')
  const parts: ReactNode[] = []
  let cursor = 0
  let index = 0
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0
    if (start > cursor) parts.push(text.slice(cursor, start))
    parts.push(<mark key={index++}>{match[0]}</mark>)
    cursor = start + match[0].length
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts.length ? parts : text
}

function estimateCardHeight(asset: LibraryAsset, colWidth: number, ratio: number) {
  if (asset.type === 'image') return colWidth / Math.max(0.5, Math.min(2, ratio))
  const innerWidth = Math.max(140, colWidth - 32)
  const charsPerLine = Math.max(12, Math.floor(innerWidth / 16))
  const lines = asset.content.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
  return 68 + Math.min(9, lines) * 24
}

async function copyPromptText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const memo = document.createElement('textarea')
    memo.value = text
    memo.style.cssText = 'position:fixed;left:-3000px'
    document.body.append(memo)
    memo.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch { ok = false }
    memo.remove()
    return ok
  }
}

function EmptyState({ title, actionLabel, onAction }: {
  title: string
  actionLabel?: string
  onAction?: () => void
}) {
  return <div className="al-glass al-empty" role="status">
    <Icon name="search" />
    <h2>{title}</h2>
    {actionLabel && onAction && <button type="button" className="al-soft" onClick={onAction}>{actionLabel}</button>}
  </div>
}

const AssetCard = memo(function AssetCard({
  asset,
  query,
  measuredMeta,
  isCopied,
  copyDisabled,
  onPreview,
  onCopy,
  onImageLoaded,
}: {
  asset: LibraryAsset
  query: string
  measuredMeta?: { ratio: number; dimensions: string }
  isCopied: boolean
  copyDisabled: boolean
  onPreview: (asset: LibraryAsset) => void
  onCopy: (asset: LibraryAsset) => void
  onImageLoaded: (id: string, img: HTMLImageElement) => void
}) {
  const onCardKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
      event.preventDefault()
      onPreview(asset)
    }
  }

  if (asset.type === 'image') {
    const cat = imageCategoryLabel(asset)
    const ratio = asset.ratio ?? measuredMeta?.ratio ?? 1
    const dims = asset.dimensions ?? measuredMeta?.dimensions ?? asset.time
    const matchedLabel = query
      ? [cat, dims, ...(asset.tags ?? [])].find((item) => norm(item).includes(norm(query))) ?? cat
      : cat

    return <article className="al-card al-photo" tabIndex={0}
      aria-label={`预览 ${asset.name}`} style={{ '--al-ratio': String(ratio) } as CSSProperties}
      onClick={() => onPreview(asset)} onKeyDown={onCardKeyDown}>
      <span className="al-pic">
        <WorkspaceImage source={asset.source} alt={asset.name} loading="lazy" decoding="async"
          draggable={false} referrerPolicy="no-referrer"
          onLoad={(event) => onImageLoaded(asset.id, event.currentTarget)} />
      </span>
      <span className="al-cap">{renderHighlighted(matchedLabel, query)}</span>
      <div className="al-peek al-row">
        <div>
          <span>{renderHighlighted(asset.name, query)}</span>
          <small>{dims}</small>
        </div>
        <div className="al-flex">
          <button type="button" className="al-icon" title="放大预览" aria-label="放大预览"
            onClick={(event) => { event.stopPropagation(); onPreview(asset) }}>
            <Icon name="expand" />
          </button>
          <button type="button" className="al-icon" title="复制图片" aria-label="复制图片"
            disabled={copyDisabled}
            onClick={(event) => { event.stopPropagation(); onCopy(asset) }}>
            <Icon name={isCopied ? 'check' : 'copy'} />
          </button>
        </div>
      </div>
    </article>
  }

  const group = promptGroupLabel(asset)
  const matchedContext = query
    ? [asset.name, group, ...(asset.tags ?? [])].filter((item) => norm(item).includes(norm(query)))
    : []

  return <article className="al-card al-prompt" tabIndex={0}
    aria-label={`预览 ${asset.name}`} onClick={() => onPreview(asset)} onKeyDown={onCardKeyDown}>
    <div className="al-row">
      <span className="al-cap">提示词</span>
      <button type="button" className={`al-orb${isCopied ? ' copied' : ''}`}
        title="复制提示词" aria-label="复制提示词" disabled={isCopied}
        onClick={(event) => { event.stopPropagation(); onCopy(asset) }}>
        <Icon name={isCopied ? 'check' : 'copy'} />
      </button>
    </div>
    {matchedContext.length > 0 && <h3>
      {matchedContext.map((item, idx) => <span key={`${item}-${idx}`}>
        {idx > 0 ? ' · ' : ''}
        {renderHighlighted(item, query)}
      </span>)}
    </h3>}
    <p>{renderHighlighted(asset.content, query)}</p>
  </article>
})

export function AssetLibrary({
  collection,
  category,
  onCategory,
  onImportImages,
  onCreatePrompt,
  onUpdatePrompt,
  onDeleteAsset,
}: AssetLibraryProps) {
  const [searchPhase, setSearchPhase] = useState<'closed' | 'open' | 'closing'>('closed')
  const searchOpen = searchPhase === 'open'
  const searchMounted = searchPhase !== 'closed'
  const [searchCategory, setSearchCategory] = useState<AssetCategory>('all')
  const [searchInput, setSearchInput] = useState('')
  const [subjectsOnly, setSubjectsOnly] = useState(false)
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches())
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [toastMsg, setToastMsg] = useState<string>()
  const [copyingImageId, setCopyingImageId] = useState<string>()
  const [copiedId, setCopiedId] = useState<string>()
  const [measuredMeta, setMeasuredMeta] = useState<Record<string, { ratio: number; dimensions: string }>>({})
  const [wallMetrics, setWallMetrics] = useState({ cols: 4, width: 1200 })

  const [formTitle, setFormTitle] = useState('')
  const [formText, setFormText] = useState('')

  const rootRef = useRef<HTMLElement>(null)
  const wallRef = useRef<HTMLDivElement>(null)
  const segRef = useRef<HTMLDivElement>(null)
  const segHoverTargetRef = useRef<HTMLButtonElement | null>(null)
  const segHoverVisibleRef = useRef(false)
  const prevCategoryRef = useRef<AssetCategory>(category)
  const wallAnimRef = useRef<Animation | null>(null)
  const cardAnimsRef = useRef<Animation[]>([])
  const searchTriggerRef = useRef<HTMLButtonElement>(null)
  const searchViewRef = useRef<HTMLElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const closeSearchTimerRef = useRef<number | undefined>(undefined)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const viewerPicRef = useRef<HTMLSpanElement>(null)
  const promptReaderBodyRef = useRef<HTMLParagraphElement>(null)
  const formTitleRef = useRef<HTMLInputElement>(null)
  const formTextRef = useRef<HTMLTextAreaElement>(null)
  const addWrapRef = useRef<HTMLDivElement>(null)
  const dragDepthRef = useRef(0)
  const toastTimerRef = useRef<number | undefined>(undefined)
  const copyTimerRef = useRef<number | undefined>(undefined)
  const keyboardRef = useRef(false)

  const query = subjectsOnly ? '' : searchInput.trim()

  const showToast = useCallback((message: string) => {
    setToastMsg(message)
    window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToastMsg(undefined), 1900)
  }, [])

  useEffect(() => () => {
    window.clearTimeout(toastTimerRef.current)
    window.clearTimeout(copyTimerRef.current)
    window.clearTimeout(closeSearchTimerRef.current)
    wallAnimRef.current?.cancel()
    for (const anim of cardAnimsRef.current) anim.cancel()
  }, [])

  useEffect(() => {
    const onPointer = () => { keyboardRef.current = false }
    const onKey = () => { keyboardRef.current = true }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [])

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (menuOpen && addWrapRef.current && !addWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('click', onDocClick)
    return () => document.removeEventListener('click', onDocClick)
  }, [menuOpen])

  useEffect(() => {
    const clearDrag = () => {
      dragDepthRef.current = 0
      setDragActive(false)
    }
    window.addEventListener('dragend', clearDrag)
    window.addEventListener('blur', clearDrag)
    return () => {
      window.removeEventListener('dragend', clearDrag)
      window.removeEventListener('blur', clearDrag)
    }
  }, [])

  useLayoutEffect(() => {
    const wall = wallRef.current
    if (!wall) return
    const sync = () => {
      const cols = Number(getComputedStyle(wall).getPropertyValue('--al-cols')) || 4
      const width = wall.clientWidth || 1200
      setWallMetrics((prev) => (prev.cols === cols && Math.abs(prev.width - width) < 4 ? prev : { cols, width }))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(wall)
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [searchOpen])

  useLayoutEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (dialog) {
      if (!el.open) el.showModal()
      if (!keyboardRef.current && dialog.kind !== 'write') el.focus({ preventScroll: true })
    } else if (el.open) {
      el.close()
    }
  }, [dialog])

  useLayoutEffect(() => {
    if (dialog?.kind !== 'write') return
    if (dialog.assetId) formTextRef.current?.focus()
    else formTitleRef.current?.focus()
  }, [dialog])

  const allImages = useMemo(
    () => collection.filter((asset): asset is ImageAssetItem => asset.type === 'image'),
    [collection],
  )
  const allPrompts = useMemo(
    () => collection.filter((asset): asset is PromptAssetItem => asset.type === 'prompt'),
    [collection],
  )

  const wallAssets = useMemo(
    () => collection.filter((asset) => category === 'all' || asset.type === category),
    [collection, category],
  )

  const masonryColumns = useMemo(() => {
    const colCount = Math.max(1, wallMetrics.cols)
    const gap = colCount <= 1 ? 14 : colCount <= 3 ? 18 : 24
    const colWidth = Math.max(180, (wallMetrics.width - gap * (colCount - 1)) / colCount)
    const columns: LibraryAsset[][] = Array.from({ length: colCount }, () => [])
    const heights = Array.from({ length: colCount }, () => 0)

    for (const asset of wallAssets) {
      const ratio = asset.type === 'image' ? (asset.ratio ?? measuredMeta[asset.id]?.ratio ?? 1) : 1
      const scores = heights.map((height, index) => {
        const col = columns[index]
        const last = col[col.length - 1]
        const repeat = Boolean(last && last.type === asset.type)
        return height + (category === 'all' && repeat ? Math.min(235, colWidth * 0.73) : 0)
      })
      const target = scores.indexOf(Math.min(...scores))
      columns[target].push(asset)
      heights[target] += estimateCardHeight(asset, colWidth, ratio)
    }
    return columns
  }, [wallAssets, wallMetrics, category, measuredMeta])

  const styleChips = useMemo(() => {
    const seen = new Set(PRESET_STYLES.map(norm))
    const extra: string[] = []
    for (const asset of collection) {
      for (const tag of asset.tags ?? []) {
        const key = norm(tag)
        if (!key || seen.has(key)) continue
        seen.add(key)
        extra.push(tag)
      }
    }
    return [...PRESET_STYLES, ...extra.slice(0, 6)]
  }, [collection])

  const searchActive = Boolean(query || searchCategory !== 'all' || subjectsOnly)

  const searchMatches = useMemo(() => {
    if (!searchActive) return []
    const needle = norm(query)
    return collection.filter((asset) => {
      if (searchCategory !== 'all' && asset.type !== searchCategory) return false
      return subjectsOnly ? isSubjectAsset(asset) : norm(searchableWords(asset)).includes(needle)
    })
  }, [collection, searchActive, searchCategory, subjectsOnly, query])

  const rememberSearch = useCallback((term = query, hasMatches = searchMatches.length > 0) => {
    const trimmed = term.trim()
    if (!trimmed || !hasMatches) return
    setRecent((prev) => {
      const next = [trimmed, ...prev.filter((item) => norm(item) !== norm(trimmed))].slice(0, 5)
      saveRecentSearches(next)
      return next
    })
  }, [query, searchMatches.length])

  useLayoutEffect(() => {
    const seg = segRef.current
    if (!seg) return
    const syncPill = () => {
      const activeButton = seg.querySelector<HTMLButtonElement>(`button[data-category="${category}"]`)
      if (!activeButton) return
      seg.style.setProperty('--al-pill-x', `${activeButton.offsetLeft}px`)
      seg.style.setProperty('--al-pill-w', `${activeButton.offsetWidth}px`)
      if (segHoverVisibleRef.current && segHoverTargetRef.current) {
        seg.style.setProperty('--al-hover-x', `${segHoverTargetRef.current.offsetLeft}px`)
        seg.style.setProperty('--al-hover-w', `${segHoverTargetRef.current.offsetWidth}px`)
      }
    }
    syncPill()
    let readyFrame = 0
    if (!seg.hasAttribute('data-pill-ready')) {
      readyFrame = requestAnimationFrame(() => {
        seg.setAttribute('data-pill-ready', '')
      })
    }
    const observer = new ResizeObserver(syncPill)
    observer.observe(seg)
    seg.querySelectorAll('button').forEach((button) => observer.observe(button))
    return () => {
      cancelAnimationFrame(readyFrame)
      observer.disconnect()
    }
  }, [category])

  useLayoutEffect(() => {
    const previous = prevCategoryRef.current
    if (previous === category) return
    const prevIndex = CATEGORY_OPTIONS.findIndex((item) => item.value === previous)
    const nextIndex = CATEGORY_OPTIONS.findIndex((item) => item.value === category)
    prevCategoryRef.current = category

    const wall = wallRef.current
    if (!wall || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    wallAnimRef.current?.cancel()
    for (const anim of cardAnimsRef.current) anim.cancel()
    cardAnimsRef.current = []

    const direction = nextIndex >= prevIndex ? 1 : -1
    const wallAnim = wall.animate(
      [
        { opacity: 0.08, transform: `translate3d(${direction * 18}px, 6px, 0) scale(.992)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      { duration: 340, easing: 'cubic-bezier(.22, 1, .36, 1)' },
    )
    wallAnimRef.current = wallAnim
    wallAnim.onfinish = () => {
      if (wallAnimRef.current === wallAnim) wallAnimRef.current = null
    }

    const cards = wall.querySelectorAll<HTMLElement>('.al-card')
    cards.forEach((card, index) => {
      if (index >= 12) return
      const anim = card.animate(
        [
          { transform: 'translate3d(0, 12px, 0) scale(.985)' },
          { transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        {
          duration: 360,
          delay: Math.min(index, 8) * 18,
          easing: 'cubic-bezier(.22, 1, .36, 1)',
          fill: 'backwards',
        },
      )
      cardAnimsRef.current.push(anim)
      anim.onfinish = () => {
        const at = cardAnimsRef.current.indexOf(anim)
        if (at >= 0) cardAnimsRef.current.splice(at, 1)
      }
    })
  }, [category])

  const showSegHover = useCallback((button: HTMLButtonElement) => {
    const seg = segRef.current
    if (!seg) return
    const wasVisible = segHoverVisibleRef.current
    if (wasVisible && segHoverTargetRef.current === button) return
    segHoverTargetRef.current = button
    segHoverVisibleRef.current = true
    seg.classList.toggle('is-hover-sliding', wasVisible)
    seg.style.setProperty('--al-hover-x', `${button.offsetLeft}px`)
    seg.style.setProperty('--al-hover-w', `${button.offsetWidth}px`)
    seg.classList.add('is-hover-visible')
  }, [])

  const hideSegHover = useCallback(() => {
    const seg = segRef.current
    if (!seg) return
    segHoverTargetRef.current = null
    segHoverVisibleRef.current = false
    seg.classList.remove('is-hover-visible', 'is-hover-sliding')
  }, [])

  const openSearch = useCallback(() => {
    window.clearTimeout(closeSearchTimerRef.current)
    closeSearchTimerRef.current = undefined
    setMenuOpen(false)
    setSubjectsOnly(false)
    setSearchCategory('all')
    setSearchInput('')
    setSearchPhase('open')
    requestAnimationFrame(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    })
  }, [])

  const finishCloseSearch = useCallback(() => {
    window.clearTimeout(closeSearchTimerRef.current)
    closeSearchTimerRef.current = undefined
    setSearchPhase('closed')
    setSubjectsOnly(false)
    setSearchCategory('all')
    setSearchInput('')
  }, [])

  const closeSearch = useCallback(() => {
    if (searchPhase !== 'open') return
    rememberSearch()
    const restoreFocus = keyboardRef.current || Boolean(searchViewRef.current?.contains(document.activeElement))
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishCloseSearch()
      if (restoreFocus && keyboardRef.current) {
        requestAnimationFrame(() => searchTriggerRef.current?.focus())
      }
      return
    }
    setSearchPhase('closing')
    window.clearTimeout(closeSearchTimerRef.current)
    closeSearchTimerRef.current = window.setTimeout(finishCloseSearch, SEARCH_EXIT_FALLBACK_MS)
    if (restoreFocus && keyboardRef.current) {
      requestAnimationFrame(() => searchTriggerRef.current?.focus())
    }
  }, [searchPhase, rememberSearch, finishCloseSearch])

  const importImageFiles = useCallback((files: File[], toastLabel = '已保存到本地资产库') => {
    if (!files.length) return
    void Promise.resolve(onImportImages(files)).then((addedCount) => {
      if (typeof addedCount === 'number' && addedCount <= 0) return
      if (category === 'prompt') onCategory('all')
      closeSearch()
      setMenuOpen(false)
      rootRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
      showToast(toastLabel)
    })
  }, [onImportImages, category, onCategory, closeSearch, showToast])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || dialog !== null ||
          document.querySelector('dialog[open], #popover.is-open')) return
      const target = event.target
      if (target instanceof HTMLElement &&
          (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
      const files = transferredImages(event.clipboardData)
      if (!files.length) return
      event.preventDefault()
      importImageFiles(files, '已粘贴保存到本地资产库')
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [dialog, importImageFiles])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (dialog || event.isComposing) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openSearch()
        return
      }
      if (event.key === 'Escape') {
        if (searchOpen) {
          event.preventDefault()
          closeSearch()
        } else if (menuOpen) {
          setMenuOpen(false)
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [dialog, searchOpen, menuOpen, openSearch, closeSearch])

  useLayoutEffect(() => {
    if (searchOpen && searchViewRef.current) searchViewRef.current.scrollTop = 0
  }, [searchOpen, query, searchCategory, subjectsOnly])

  const handleImageLoaded = useCallback((id: string, img: HTMLImageElement) => {
    if (!img.naturalWidth || !img.naturalHeight) return
    const ratio = Math.max(0.5, Math.min(2, img.naturalWidth / img.naturalHeight))
    const dimensions = `${img.naturalWidth} × ${img.naturalHeight}`
    setMeasuredMeta((prev) => {
      const current = prev[id]
      if (current && Math.abs(current.ratio - ratio) < 0.01 && current.dimensions === dimensions) return prev
      return { ...prev, [id]: { ratio, dimensions } }
    })
  }, [])

  const openAssetPreview = useCallback((asset: LibraryAsset) => {
    if (searchOpen) rememberSearch()
    setDialog({ kind: asset.type === 'image' ? 'viewer' : 'reader', assetId: asset.id })
  }, [searchOpen, rememberSearch])

  const openWriteDialog = useCallback((asset?: PromptAssetItem) => {
    setFormTitle(asset?.name ?? '')
    setFormText(asset?.content ?? '')
    setDialog({ kind: 'write', assetId: asset?.id })
  }, [])

  const handleCopyAsset = useCallback(async (asset: LibraryAsset) => {
    if (asset.type === 'image') {
      setCopyingImageId(asset.id)
      try {
        await copyOriginalImage(asset.source)
      } catch (error) {
        showToast(error instanceof Error ? error.message : '无法复制图片')
        return
      } finally {
        setCopyingImageId(undefined)
      }
    } else if (!await copyPromptText(asset.content)) {
      setDialog({ kind: 'reader', assetId: asset.id })
      requestAnimationFrame(() => {
        const p = promptReaderBodyRef.current
        if (!p) return
        const selection = window.getSelection()
        selection?.selectAllChildren(p)
      })
      showToast('已选中文本，请手动复制')
      return
    }
    setCopiedId(asset.id)
    window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopiedId(undefined), 1500)
    showToast(asset.type === 'image' ? '图片已复制' : '提示词已复制')
  }, [showToast])

  const handleDownloadImage = useCallback(async (asset: ImageAssetItem) => {
    try {
      await downloadOriginalImage(asset.source, asset.name)
    } catch {
      showToast('无法下载原图')
    }
  }, [showToast])

  const viewerAsset = dialog?.kind === 'viewer'
    ? allImages.find((item) => item.id === dialog.assetId)
    : undefined
  const readerAsset = dialog?.kind === 'reader'
    ? allPrompts.find((item) => item.id === dialog.assetId)
    : undefined
  const editingAsset = dialog?.kind === 'write' && dialog.assetId
    ? allPrompts.find((item) => item.id === dialog.assetId)
    : undefined

  useLayoutEffect(() => {
    const pic = viewerPicRef.current
    const source = viewerAsset?.source
    if (!pic || !source) return
    if (typeof source === 'string') {
      pic.style.setProperty('--al-preview-image', `url(${JSON.stringify(source)})`)
      return
    }
    const url = acquireLocalImageUrl(source.blob)
    pic.style.setProperty('--al-preview-image', `url(${JSON.stringify(url)})`)
    return () => releaseLocalImageUrl(source.blob)
  }, [viewerAsset?.source])

  const handleDragEnter = (event: ReactDragEvent<HTMLElement>) => {
    if (dialog || !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (!hasReadableImageTransfer(event.dataTransfer)) return
    dragDepthRef.current += 1
    setDragActive(true)
  }

  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = !dialog && hasReadableImageTransfer(event.dataTransfer) ? 'copy' : 'none'
  }

  const handleDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    const next = Math.max(0, dragDepthRef.current - 1)
    const leftRoot = event.relatedTarget instanceof Node ? !event.currentTarget.contains(event.relatedTarget) : next === 0
    dragDepthRef.current = leftRoot ? 0 : next
    if (dragDepthRef.current === 0) setDragActive(false)
  }

  const handleDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragActive(false)
    if (dialog) return
    const files = transferredImages(event.dataTransfer)
    if (!files.length) {
      showToast('仅支持拖入图片文件')
      return
    }
    importImageFiles(files, '已拖入保存到本地资产库')
  }

  const matchedImages = searchMatches.filter((item): item is ImageAssetItem => item.type === 'image')
  const matchedPrompts = searchMatches.filter((item): item is PromptAssetItem => item.type === 'prompt')
  const subjectCount = collection.filter(isSubjectAsset).length

  return <section ref={rootRef} className="asset-library" aria-label="资产"
    onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
    <div className={`al-wrap${searchOpen ? ' is-search-open' : ''}`} aria-hidden={searchOpen} inert={searchOpen}>
      <div className="al-bar">
        <div className="al-flex">
          <div ref={segRef} className="al-seg" role="group" aria-label="资产分类"
            onPointerOver={(event) => {
              if (event.pointerType === 'touch') return
              const button = (event.target as Element).closest<HTMLButtonElement>('button[data-category]')
              if (button) showSegHover(button)
            }}
            onPointerLeave={hideSegHover}
            onFocus={(event) => {
              const button = event.target.closest<HTMLButtonElement>('button[data-category]')
              if (button && event.target.matches(':focus-visible')) showSegHover(button)
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) {
                hideSegHover()
              }
            }}>
            <span className="al-seg-hover" aria-hidden="true" />
            <span className="al-seg-pill" aria-hidden="true" />
            {CATEGORY_OPTIONS.map(({ value, label }) => {
              const active = category === value
              return <button key={value} type="button" data-category={value} className={active ? 'on' : undefined}
                aria-pressed={active} onClick={() => {
                  onCategory(value)
                  if ((rootRef.current?.scrollTop ?? 0) > 4) {
                    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
                    rootRef.current?.scrollTo({ top: 0, behavior })
                  }
                }}>{label}</button>
            })}
          </div>
          <div className="al-flex al-barActions">
            <button ref={searchTriggerRef} type="button" className="al-soft al-searchTrigger" aria-label="搜索视图"
              aria-expanded={searchOpen} onClick={openSearch}>
              <Icon name="search" />
              <span>搜索视图</span>
              <kbd>⌘K</kbd>
            </button>
            <div ref={addWrapRef} className="al-addWrap">
              <button type="button" className="al-primary" aria-label="添加内容"
                aria-expanded={menuOpen} onClick={() => setMenuOpen((prev) => !prev)}>
                <Icon name="plus" />
                <span>添加内容</span>
              </button>
              <div className="al-menu al-panel" hidden={!menuOpen}>
                <button type="button" onClick={() => { setMenuOpen(false); fileInputRef.current?.click() }}>
                  <Icon name="photo" />上传照片资产
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); openWriteDialog() }}>
                  <Icon name="note" />新建提示词卡片
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {wallAssets.length > 0 ? <div ref={wallRef} className="al-wall">
        {masonryColumns.map((column, columnIndex) => <div key={columnIndex} className="al-column">
          {column.map((asset) => <AssetCard key={asset.id} asset={asset} query=""
            measuredMeta={measuredMeta[asset.id]}
            isCopied={copiedId === asset.id}
            copyDisabled={asset.type === 'image' ? (copyingImageId !== undefined || copiedId === asset.id) : copiedId === asset.id}
            onPreview={openAssetPreview} onCopy={handleCopyAsset} onImageLoaded={handleImageLoaded} />)}
        </div>)}
      </div> : <div ref={wallRef} className="al-wall al-wall-empty">
        {category !== 'all'
          ? <EmptyState title="这个分类还没有资产" actionLabel="查看全部资产" onAction={() => onCategory('all')} />
          : <EmptyState title="还没有资产，拖入、粘贴图片或新建提示词吧" actionLabel="新建提示词卡片"
              onAction={() => openWriteDialog()} />}
      </div>}
    </div>

    {searchMounted && <section ref={searchViewRef}
      className={`al-search-view${searchPhase === 'closing' ? ' is-closing' : ''}`}
      aria-label="搜索资产"
      onAnimationEnd={(event) => {
        if (searchPhase === 'closing' && event.target === event.currentTarget) finishCloseSearch()
      }}>
      <div className="al-inner">
        <button type="button" className="al-soft al-back" onClick={closeSearch}>
          <Icon name="back" />返回内容页 <kbd>Esc</kbd>
        </button>
        <div className="al-searchBox">
          <Icon name="search" />
          <input ref={searchInputRef} value={searchInput} maxLength={128} autoComplete="off"
            aria-label="搜索资产名称、提示词" placeholder="搜索资产名称、提示词…"
            onChange={(event) => {
              setSubjectsOnly(false)
              setSearchInput(event.currentTarget.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                rememberSearch()
                searchViewRef.current?.querySelector<HTMLElement>('.al-card')?.focus()
              }
            }} />
          <small className="al-count" aria-live="polite" hidden={!searchActive}>命中 {searchMatches.length} 项</small>
          <button type="button" className="al-icon" aria-label="清空" hidden={!searchActive}
            onClick={() => {
              setSubjectsOnly(false)
              setSearchInput('')
              setSearchCategory('all')
              searchInputRef.current?.focus()
            }}>
            <Icon name="x" />
          </button>
        </div>

        <div className="al-rail">
          {CATEGORY_OPTIONS.map(({ value, label }) => <button key={value} type="button"
            className={`al-chip${searchCategory === value ? ' on' : ''}`}
            onClick={() => setSearchCategory(value)}>{label}</button>)}
          <i />
          {styleChips.map((term) => <button key={term} type="button"
            className={`al-chip${!subjectsOnly && norm(term) === norm(query) ? ' on' : ''}`}
            onClick={() => {
              setSubjectsOnly(false)
              setSearchInput(term)
              const needle = norm(term)
              const hits = collection.some((asset) =>
                (searchCategory === 'all' || asset.type === searchCategory) &&
                norm(searchableWords(asset)).includes(needle))
              rememberSearch(term, hits)
            }}>{term}</button>)}
        </div>

        {!searchActive ? <div className="al-explore">
          {recent.length > 0 && <section className="al-block">
            <div className="al-row">
              <h2>最近搜索</h2>
              <button type="button" onClick={() => { setRecent([]); saveRecentSearches([]) }}>清空记录</button>
            </div>
            <div className="al-shades">
              {recent.map((term) => <button key={term} type="button" className="al-chip"
                onClick={() => {
                  setSubjectsOnly(false)
                  setSearchInput(term)
                  rememberSearch(term, true)
                }}>
                <Icon name="clock" />{term}
              </button>)}
            </div>
          </section>}

          <section className="al-block">
            <h2>快捷分类</h2>
            <div className="al-shortcuts">
              <button type="button" className="al-shortcut al-glass" onClick={() => {
                setSubjectsOnly(false)
                setSearchCategory('image')
                setSearchInput('')
                searchInputRef.current?.focus()
              }}>
                <span className="al-sample">
                  {allImages.slice(0, 2).map((img) => <span key={img.id} className="al-pic">
                    <WorkspaceImage source={img.source} alt="" draggable={false} referrerPolicy="no-referrer" />
                  </span>)}
                </span>
                <span><strong>全部照片</strong><small>{allImages.length} 张</small></span>
                <Icon name="next" />
              </button>

              <button type="button" className="al-shortcut al-glass" onClick={() => {
                setSubjectsOnly(false)
                setSearchCategory('prompt')
                setSearchInput('')
                searchInputRef.current?.focus()
              }}>
                <span className="al-sample"><Icon name="note" /></span>
                <span><strong>全部提示词</strong><small>{allPrompts.length} 条</small></span>
                <Icon name="next" />
              </button>

              <button type="button" className="al-shortcut al-glass" onClick={() => {
                setSubjectsOnly(true)
                setSearchCategory('all')
                setSearchInput('3D 与角色资产')
                searchInputRef.current?.focus()
                searchInputRef.current?.select()
              }}>
                <span className="al-sample"><Icon name="cube" /></span>
                <span><strong>3D 与角色资产</strong><small>{subjectCount} 项</small></span>
                <Icon name="next" />
              </button>
            </div>
          </section>
        </div> : !searchMatches.length ? <EmptyState title="未找到匹配资产" actionLabel="重置搜索条件"
          onAction={() => {
            setSubjectsOnly(false)
            setSearchInput('')
            setSearchCategory('all')
            searchInputRef.current?.focus()
          }} /> : <>
          {matchedImages.length > 0 && <section className="al-block">
            <h2>匹配的照片 <small>{matchedImages.length}</small></h2>
            <div className={`al-results${matchedImages.length <= 3 ? ' trio' : ''}`}>
              {matchedImages.map((item) => <AssetCard key={item.id} asset={item} query={query}
                measuredMeta={measuredMeta[item.id]}
                isCopied={copiedId === item.id}
                copyDisabled={copyingImageId !== undefined || copiedId === item.id}
                onPreview={openAssetPreview} onCopy={handleCopyAsset} onImageLoaded={handleImageLoaded} />)}
            </div>
          </section>}
          {matchedPrompts.length > 0 && <section className="al-block">
            <h2>匹配的提示词 <small>{matchedPrompts.length}</small></h2>
            <div className="al-results al-wide">
              {matchedPrompts.map((item) => <AssetCard key={item.id} asset={item} query={query}
                measuredMeta={measuredMeta[item.id]}
                isCopied={copiedId === item.id}
                copyDisabled={copiedId === item.id}
                onPreview={openAssetPreview} onCopy={handleCopyAsset} onImageLoaded={handleImageLoaded} />)}
            </div>
          </section>}
        </>}
      </div>
    </section>}

    {dragActive && <div className="al-dropzone" aria-hidden="true">
      <div className="al-dropzone-card al-panel">
        <Icon name="photo" />
        <strong>松开即可添加到资产库</strong>
        <small>支持 PNG、JPG、WebP、GIF、AVIF 等图片格式</small>
      </div>
    </div>}

    <input ref={fileInputRef} type="file" hidden accept="image/*" multiple onChange={(event) => {
      const input = event.currentTarget
      const files = Array.from(input.files ?? [])
      input.value = ''
      importImageFiles(files)
    }} />

    <dialog ref={dialogRef} tabIndex={-1}
      className={`al-dialog al-panel${dialog?.kind === 'reader' || dialog?.kind === 'write' || dialog?.kind === 'delete' ? ' mini' : ''}`}
      aria-labelledby="al-dialog-heading"
      onClose={() => setDialog(null)}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) {
          setDialog(null)
        }
      }}>
      {dialog && <button type="button" className="al-close al-orb" title="关闭" aria-label="关闭"
        onClick={() => setDialog(null)}>
        <Icon name="x" />
      </button>}

      {dialog?.kind === 'viewer' && viewerAsset && <section className="al-viewer">
        <span ref={viewerPicRef} className="al-pic">
          <WorkspaceImage source={viewerAsset.source} alt={viewerAsset.name} decoding="async" referrerPolicy="no-referrer"
            onLoad={(event) => handleImageLoaded(viewerAsset.id, event.currentTarget)} />
        </span>
        <div className="al-row al-caption">
          <div>
            <h2 id="al-dialog-heading">{viewerAsset.name}</h2>
            <small>{imageCategoryLabel(viewerAsset)}　·　{viewerAsset.dimensions ?? measuredMeta[viewerAsset.id]?.dimensions ?? viewerAsset.time}</small>
            {(viewerAsset.tags?.length ?? 0) > 0 && <div className="al-tags">
              {viewerAsset.tags!.map((tag) => <span key={tag}>{tag}</span>)}
            </div>}
          </div>
          <div className="al-flex">
            <button type="button" className="al-soft" onClick={() => void handleDownloadImage(viewerAsset)}>
              <Icon name="save" />下载原图
            </button>
            <button type="button" className="al-primary"
              disabled={copyingImageId !== undefined || copiedId === viewerAsset.id}
              onClick={() => void handleCopyAsset(viewerAsset)}>
              <Icon name={copiedId === viewerAsset.id ? 'check' : 'copy'} />
              {copyingImageId === viewerAsset.id ? '复制中…' : copiedId === viewerAsset.id ? '复制成功' : '复制图片'}
            </button>
            <button type="button" className="al-soft al-danger" aria-label="删除图片"
              onClick={() => setDialog({ kind: 'delete', asset: viewerAsset })}>
              <Icon name="trash" />删除
            </button>
          </div>
        </div>
      </section>}

      {dialog?.kind === 'reader' && readerAsset && <section className="al-detail al-reader">
        <div className="al-flex">
          <span className="al-cap"><Icon name="note" />提示词 · {renderHighlighted(promptGroupLabel(readerAsset), searchOpen ? query : '')}</span>
          <small>{promptCharCount(readerAsset.content)}</small>
        </div>
        <h2 id="al-dialog-heading">{readerAsset.name}</h2>
        <p ref={promptReaderBodyRef}>{renderHighlighted(readerAsset.content, searchOpen ? query : '')}</p>
        {(readerAsset.tags?.length ?? 0) > 0 && <div className="al-tags">
          {readerAsset.tags!.map((tag) => <span key={tag}>{renderHighlighted(tag, searchOpen ? query : '')}</span>)}
        </div>}
        <div className="al-flex al-actions">
          <button type="button" className={`al-primary${copiedId === readerAsset.id ? ' copied' : ''}`}
            disabled={copiedId === readerAsset.id}
            onClick={() => void handleCopyAsset(readerAsset)}>
            <Icon name={copiedId === readerAsset.id ? 'check' : 'copy'} />
            {copiedId === readerAsset.id ? '已复制' : '复制提示词'}
          </button>
          <button type="button" className="al-soft" onClick={() => openWriteDialog(readerAsset)}>编辑内容</button>
          <button type="button" className="al-soft al-danger" onClick={() => setDialog({ kind: 'delete', asset: readerAsset })}>
            <Icon name="trash" />删除
          </button>
        </div>
      </section>}

      {dialog?.kind === 'write' && <form className="al-detail" onSubmit={(event) => {
        event.preventDefault()
        const title = formTitle.trim()
        const content = formText.trim()
        if (!title || !content) {
          showToast('请填写标题和提示词')
          return
        }
        if (editingAsset) {
          onUpdatePrompt(editingAsset.id, title, content)
          setDialog({ kind: 'reader', assetId: editingAsset.id })
          showToast('已保存到本地资产库')
        } else {
          onCreatePrompt(title, content)
          setDialog(null)
          onCategory('all')
          rootRef.current?.scrollTo({ top: 0 })
          showToast('已保存到本地资产库')
        }
      }}>
        <h2 id="al-dialog-heading">{editingAsset ? '编辑提示词' : '新建提示词'}</h2>
        <input ref={formTitleRef} value={formTitle} aria-label="标题" placeholder="提示词标题"
          required maxLength={42} onChange={(event) => setFormTitle(event.currentTarget.value)} />
        <textarea ref={formTextRef} value={formText} aria-label="提示词" placeholder="描述你想要的画面…"
          rows={8} required maxLength={8000} onChange={(event) => setFormText(event.currentTarget.value)} />
        <div className="al-flex">
          <button type="submit" className="al-primary">{editingAsset ? '保存修改' : '保存到资产库'}</button>
          <button type="button" className="al-soft"
            onClick={() => editingAsset ? setDialog({ kind: 'reader', assetId: editingAsset.id }) : setDialog(null)}>
            取消
          </button>
        </div>
      </form>}

      {dialog?.kind === 'delete' && <div className="al-detail al-delete-modal">
        <h2 id="al-dialog-heading">删除{dialog.asset.type === 'image' ? '图片' : '提示词'}资产？</h2>
        <p>将「{dialog.asset.name}」从资产库移除。{dialog.asset.type === 'image' ? '画布仍在使用的图片会保留，未被引用的本地原图会清理。' : ''}</p>
        <div className="al-flex">
          <button type="button" className="al-soft" onClick={() => setDialog(null)}>取消</button>
          <button type="button" className="al-primary" onClick={() => {
            const target = dialog.asset
            onDeleteAsset(target)
            setDialog(null)
            showToast('已从资产库移除')
          }}>删除</button>
        </div>
      </div>}

      {dialog && toastMsg && <div className="al-toast" role="status">{toastMsg}</div>}
    </dialog>

    {!dialog && toastMsg && <div className="al-toast" role="status">{toastMsg}</div>}
  </section>
}
