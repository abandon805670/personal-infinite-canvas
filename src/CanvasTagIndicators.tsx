import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { artwork } from './artwork'
import { imageCardTags } from './imageCardTags'
import type { ImageCardTagColor } from './imageCardTags'
import { CanvasPreviewImage } from './CanvasPreviewImage'
import { previewEdge } from './canvasPreview'
import { displayedImageResult } from './projects'
import type { ImageNode } from './projects'
import { useSlidingHighlights } from './settings/controls'
import { clamp, px } from './ui'
import { WorkspaceImage } from './WorkspaceImage'

function centeredLeft(anchor: HTMLElement, width: number) {
  const bounds = anchor.getBoundingClientRect()
  return bounds.left + (bounds.width - width) / 2
}

function fitInViewport(left: number, width: number) {
  return clamp(left, 8, document.documentElement.clientWidth - width - 8)
}

function positionHint({ currentTarget }: { currentTarget: HTMLButtonElement }) {
  const hint = currentTarget.querySelector<HTMLElement>('.canvas-tag-hint')
  if (!hint) return
  const left = centeredLeft(currentTarget, hint.offsetWidth)
  currentTarget.style.setProperty('--canvas-tag-hint-shift', px(fitInViewport(left, hint.offsetWidth) - left))
}

export const CanvasTagIndicators = memo(function CanvasTagIndicators({ nodes, onJumpToNode }: {
  nodes: readonly ImageNode[]
  onJumpToNode: (id: string) => void
}) {
  const [selection, setSelection] = useState<{ color: ImageCardTagColor; open: boolean }>()
  const [hoveredNode, setHoveredNode] = useState<string>()
  const indicators = useRef<HTMLDivElement>(null)
  const selectedDot = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const tags = useMemo(() => {
    const groups = new Map<ImageCardTagColor, ImageNode[]>()
    for (const node of nodes) {
      if (!node.tagColor) continue
      const matching = groups.get(node.tagColor)
      if (matching) matching.push(node)
      else groups.set(node.tagColor, [node])
    }
    return imageCardTags.map((tag) => ({ ...tag, nodes: groups.get(tag.id) ?? [] }))
  }, [nodes])
  const selectedTag = tags.find((tag) => tag.id === selection?.color && tag.nodes.length > 0)
  if (selection && !selectedTag) setSelection(undefined)
  const open = Boolean(selection?.open && selectedTag)
  const { container: panel, activeMarker: highlight } = useSlidingHighlights<HTMLUListElement, HTMLLIElement>(
    'button[data-highlight]', undefined, open,
  )

  useLayoutEffect(() => {
    const group = indicators.current
    const anchor = selectedDot.current
    const list = panel.current
    if (!group || !anchor || !list) return
    const position = () => {
      const width = list.offsetWidth
      const centered = centeredLeft(anchor, width)
      const left = fitInViewport(centered, width)
      list.style.left = px(left - group.getBoundingClientRect().left)
      list.style.setProperty('--canvas-tag-list-origin', px(centered - left + width / 2))
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(group)
    observer.observe(list)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [panel, selection?.color])

  useEffect(() => {
    if (!open) return
    function close() {
      setHoveredNode(undefined)
      setSelection((current) => current?.open ? { ...current, open: false } : current)
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !indicators.current?.contains(event.target)) close()
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || document.querySelector('dialog[open], #popover.is-open')) return
      event.preventDefault()
      event.stopPropagation()
      selectedDot.current?.focus({ preventScroll: true })
      close()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  return <div ref={indicators} className="canvas-tag-indicators" data-present={tags.some((tag) => tag.nodes.length > 0) || undefined}
    role="group" aria-label="画布标签">
    {tags.map(({ id, label, color, nodes }) => {
      const count = nodes.length
      const isSelected = selection?.color === id
      const expanded = open && isSelected
      return <button key={id} ref={isSelected ? selectedDot : undefined} type="button" className="canvas-tag-indicator"
        aria-label={`${label}，${count}个节点`} aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
        data-present={count > 0 || undefined} inert={count === 0} style={{ backgroundColor: color }}
        onPointerEnter={positionHint} onFocus={positionHint}
        onClick={() => {
          setHoveredNode(undefined)
          setSelection((current) => ({ color: id, open: current?.color !== id || !current.open }))
        }}>
        <span className="canvas-tag-hint" aria-hidden="true"><span>{label}</span><span>·</span><span>{count}个节点</span></span>
      </button>
    })}
    {selectedTag && <ul key={selectedTag.id} ref={panel} id={panelId} className="canvas-tag-node-list" tabIndex={0} role="list"
      data-open={open || undefined} inert={!open} onPointerLeave={() => setHoveredNode(undefined)}
      onPointerCancel={() => setHoveredNode(undefined)}
      aria-label={`${selectedTag.label}标签节点`}>
      {selectedTag.nodes.map((node) => {
        const name = node.name || '图片'
        const result = displayedImageResult(node)
        const source = result?.source
        const size = result?.size
        const edge = size ? previewEdge(size, 20 * window.devicePixelRatio *
          Math.max(size.width, size.height) / Math.min(size.width, size.height)) : 0
        return <li key={node.id} className="canvas-tag-node-row">
          <button type="button" aria-label={`定位到${name}`} data-highlight={open && hoveredNode === node.id ? '' : undefined}
            onPointerEnter={(event) => { if (event.pointerType !== 'touch') setHoveredNode(node.id) }}
            onClick={() => onJumpToNode(node.id)}>
            <span className="canvas-tag-node-thumb" data-empty={source ? undefined : ''}>
              {source && typeof source !== 'string' && size
                ? <CanvasPreviewImage blob={source.blob} size={size} edge={edge} priority={3}
                    alt="" draggable={false} referrerPolicy="no-referrer" />
                : source ? <WorkspaceImage source={source} alt="" draggable={false} referrerPolicy="no-referrer" />
                : <img src={artwork.imagePlaceholder} alt="" draggable={false} />}
            </span>
            <span className="canvas-tag-node-name" title={name}>{name}</span>
          </button>
        </li>
      })}
      <li ref={highlight} className="setting-highlight canvas-tag-node-highlight" aria-hidden="true" />
    </ul>}
  </div>
})
