import { useLayoutEffect, useRef, useState } from 'react'
import { artwork } from './artwork'
import { CanvasCardPorts } from './CanvasConnections'
import type { CanvasPort } from './CanvasConnections'
import { InlineNameInput } from './InlineNameInput'
import type { CanvasPoint, ImageSize, MediaNode } from './projects'
import { px } from './ui'
import type { CustomStyle } from './ui'

export function CanvasTextCard({ cardRef, uiScale, node, selected, boxed, highlighted, entering, dragging, pickingReferences, onPickReference, renaming, resizing, connectingPort,
  connectionTarget, portFollowing, portStyle, onSelect, onStartRename, onFinishRename, onUpdate, onResize }: {
  cardRef?: React.RefObject<HTMLElement | null>
  uiScale: number
  node: MediaNode & ImageSize
  selected: boolean
  boxed: boolean
  highlighted: boolean
  entering: boolean
  dragging: boolean
  pickingReferences: boolean
  onPickReference?: () => void
  renaming: boolean
  resizing: boolean
  connectingPort?: CanvasPort
  connectionTarget: boolean
  portFollowing: boolean
  portStyle: (port: CanvasPort) => CustomStyle | undefined
  onSelect: () => void
  onStartRename: () => void
  onFinishRename: (name?: string) => void
  onUpdate: (prompt: string) => void
  onResize: (delta: CanvasPoint, group: symbol) => void
}) {
  const [editing, setEditing] = useState(false)
  const body = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const keyResize = useRef<{ group: symbol; time: number } | null>(null)
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false
      body.current?.focus({ preventScroll: true })
    }
  }, [editing])
  const name = node.name || 'Text'
  const style: CustomStyle = {
    '--canvas-ui-scale': uiScale,
    left: px(node.x), top: px(node.y), '--canvas-image-width': px(node.width), '--canvas-image-height': px(node.height),
  }
  return <article ref={cardRef} className={['canvas-media-node', 'canvas-text-node', selected && 'is-selected',
    entering && 'is-entering', dragging && 'is-dragging', connectionTarget && 'is-connection-target'].filter(Boolean).join(' ')}
    data-node-id={node.id} data-box-selected={boxed ? '' : undefined} data-box-highlight={highlighted ? '' : undefined}
    data-connecting-port={connectingPort} data-port-following={portFollowing ? '' : undefined}
    data-reference-candidate={onPickReference ? '' : undefined}
    aria-label={node.name ? `文本卡片 ${node.name}` : '文本卡片'} inert={pickingReferences && !onPickReference}
    style={style} onFocus={pickingReferences ? undefined : onSelect} onClick={onPickReference}>
    <div className="canvas-text-label">
      <img src={artwork.addText} alt="" draggable={false} />
      {renaming
        ? <InlineNameInput name={name} label="文本卡片名称" className="canvas-card-name-input" onFinish={(value, refocus) => {
            onFinishRename(value === name ? undefined : value)
            if (refocus) body.current?.focus({ preventScroll: true })
          }} />
        : <span className="canvas-card-name" title={node.name}>{name}</span>}
    </div>
    {editing
      ? <textarea autoFocus className="canvas-text-body canvas-text-editor" aria-label="文本内容"
        placeholder="双击开始编辑..." value={node.prompt} onChange={(event) => onUpdate(event.currentTarget.value)}
        onBlur={() => setEditing(false)} onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            restoreFocus.current = true
            setEditing(false)
          }
        }} />
      : <button ref={body} type="button" className="canvas-text-body"
        aria-label={onPickReference ? `添加上游文本「${name}」` : '编辑文本'} aria-pressed={selected || boxed}
        onDoubleClick={() => { if (!pickingReferences) setEditing(true) }}
        onClick={(event) => { if (!pickingReferences && event.detail === 0) setEditing(true) }}
        onKeyDown={(event) => {
          if (event.code === 'Space') event.stopPropagation()
          if (event.key === 'F2') {
            event.preventDefault()
            onStartRename()
          }
        }}>
        <span className={node.prompt ? undefined : 'canvas-text-placeholder'}>{node.prompt || '双击开始编辑...'}</span>
        {onPickReference && <span className="canvas-reference-hover" aria-hidden="true" />}
      </button>}
    <CanvasCardPorts portStyle={portStyle} />
    {selected && !editing && <button type="button" className="canvas-text-resize" aria-label="调整文本卡片大小"
      data-resizing={resizing ? '' : undefined} onBlur={() => { keyResize.current = null }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 10 : 1
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        if (dx || dy) {
          event.preventDefault()
          event.stopPropagation()
          const time = performance.now()
          const last = keyResize.current
          const group = last && time - last.time < 500 ? last.group : Symbol()
          keyResize.current = { group, time }
          onResize({ x: dx, y: dy }, group)
        }
      }}>
      <svg viewBox="0 0 18 18" width="18" height="18" fill="none" aria-hidden="true">
        <path d="M2 16A14 14 0 0 0 16 2" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
    </button>}
  </article>
}
