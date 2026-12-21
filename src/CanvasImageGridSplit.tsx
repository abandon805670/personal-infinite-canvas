import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { cropImageGrid, equalGridEdges } from './imageGrid'
import { ImageGridDividers } from './ImageGridDividers'
import { WorkspaceImage } from './WorkspaceImage'
import type { ImageGridSize, ImageGridTile } from './imageGrid'
import type { ImageSize, ImageSource } from './projects'
import cancelIcon from './assets/image-card/grid-split-cancel.svg'
import resetIcon from './assets/image-card/grid-split-reset.svg'
import sendIcon from './assets/image-card/grid-split-send.svg'
import timesIcon from './assets/image-card/grid-split-times.svg'

const options = Array.from({ length: 16 }, (_, index) => ({ rows: Math.floor(index / 4) + 1, columns: index % 4 + 1 }))

export function ImageGridPicker({ size, onChoose }: {
  size?: ImageSize
  onChoose: (grid: ImageGridSize, focusPreview: boolean) => void
}) {
  const [hover, setHover] = useState<ImageGridSize>()
  const [focus, setFocus] = useState<ImageGridSize>()
  const active = hover ?? focus

  return <>
    <div className="canvas-grid-options" onPointerLeave={() => setHover(undefined)}>
      {options.map((option) => {
        const { rows, columns } = option
        return <button type="button" key={rows + ':' + columns} aria-label={`${rows} 行 ${columns} 列`}
          data-highlight={active && rows <= active.rows && columns <= active.columns || undefined}
          disabled={size && (rows > size.height || columns > size.width)}
          onPointerEnter={(event) => {
            if (event.pointerType !== 'touch') setHover(event.currentTarget.disabled ? undefined : option)
          }}
          onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setFocus(option) }}
          onBlur={() => setFocus(undefined)}
          onClick={(event) => onChoose(option, event.detail === 0)} />
      })}
    </div>
    <span className="canvas-grid-dimensions" aria-hidden="true" data-visible={Boolean(active) || undefined}>
      {active?.rows ?? 1}<img src={timesIcon} alt="" />{active?.columns ?? 1}
    </span>
  </>
}

interface GridPreviewProps {
  source: ImageSource
  sourceSize?: ImageSize
  size: ImageGridSize
  grid: RefObject<HTMLDivElement | null>
  actions: RefObject<HTMLDivElement | null>
  focusPreview: boolean
  onCancel: () => void
  onSend: (tiles: ImageGridTile[]) => boolean
}

// Each interior edge gives half of the two-pixel visual gap to its adjacent cell.
function cellInset(edge: number) {
  return edge === 0 ? '0px' : `calc(${edge * 100}% + 1px)`
}

export function ImageGridPreview({ source, sourceSize, size, grid, actions, focusPreview, onCancel, onSend }: GridPreviewProps) {
  const { rows, columns } = size
  const cells = Array.from({ length: rows * columns }, (_, index) => index)
  const maskId = useId()
  const equalEdges = useMemo(() => equalGridEdges({ rows, columns }), [rows, columns])
  const [edges, setEdges] = useState(equalEdges)
  const adjusted = edges.rows.some((edge, i) => edge !== equalEdges.rows[i])
    || edges.columns.some((edge, i) => edge !== equalEdges.columns[i])
  const [selected, setSelected] = useState(() => new Set(cells))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const processing = useRef<AbortController>(null)
  const gapOutline = useRef<SVGPathElement>(null)

  useLayoutEffect(() => () => processing.current?.abort(), [])
  useLayoutEffect(() => {
    if (focusPreview) grid.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [focusPreview, grid])
  useLayoutEffect(() => {
    const preview = grid.current
    const outline = gapOutline.current
    if (!preview || !outline) return
    const buttons = Array.from(preview.querySelectorAll('button'))

    const updateOutline = () => {
      const bounds = preview.getBoundingClientRect()
      const style = getComputedStyle(preview)
      const radius = parseFloat(style.borderTopLeftRadius)
      const radiusLimit = parseFloat(style.getPropertyValue('--canvas-grid-cell-radius-limit')) / 100
      const windows = buttons.map((button) => {
        const cell = button.getBoundingClientRect()
        const left = cell.left - bounds.left
        const top = cell.top - bounds.top
        const right = cell.right - bounds.left
        const bottom = cell.bottom - bounds.top
        const rx = Math.min(radius, cell.width * radiusLimit)
        const ry = Math.min(radius, cell.height * radiusLimit)
        const corner = `A ${rx} ${ry} 0 0 1`
        return `M ${left + rx} ${top} H ${right - rx} ${corner} ${right} ${top + ry}
          V ${bottom - ry} ${corner} ${right - rx} ${bottom}
          H ${left + rx} ${corner} ${left} ${bottom - ry}
          V ${top + ry} ${corner} ${left + rx} ${top} Z`
      })
      // The even-odd clip leaves a window over each tile and paints the gaps between them.
      outline.setAttribute('d', `M 0 0 H ${bounds.width} V ${bounds.height} H 0 Z ${windows.join(' ')}`)
    }

    updateOutline()
    const resize = new ResizeObserver(updateOutline)
    resize.observe(preview)
    buttons.forEach(button => resize.observe(button))
    return () => resize.disconnect()
  }, [grid, rows, columns])

  function toggle(index: number) {
    setMessage('')
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  function resetGrid() {
    setEdges(equalEdges)
    setMessage('')
    grid.current?.querySelector<HTMLElement>('[role="separator"]')?.focus({ preventScroll: true })
  }

  async function send() {
    if (!selected.size || processing.current) return
    const controller = new AbortController()
    processing.current = controller
    setBusy(true)
    setMessage('')
    try {
      const tiles = await cropImageGrid(source, size, selected, controller.signal, edges)
      controller.signal.throwIfAborted()
      if (onSend(tiles)) return
      setMessage('原图已变更，请重新切分。')
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : '无法切分图片，请重试。')
    } finally {
      if (!controller.signal.aborted) {
        processing.current = null
        setBusy(false)
      }
    }
  }

  return <>
    <div ref={grid} className="canvas-grid-preview" role="group" aria-label="切分预览" aria-busy={busy || undefined}>
      <svg className="canvas-grid-clip" width="0" height="0" aria-hidden="true">
        <clipPath id={maskId}>
          <path ref={gapOutline} clipRule="evenodd" />
        </clipPath>
      </svg>
      <div className="canvas-grid-mask" aria-hidden="true" style={{ clipPath: `url("#${maskId}")` }}>
        <WorkspaceImage source={source} alt="" draggable={false} referrerPolicy="no-referrer" />
      </div>
      {cells.map((index) => {
        const included = selected.has(index)
        const row = Math.floor(index / columns)
        const column = index % columns
        const label = `第 ${row + 1} 行第 ${column + 1} 列`
        return <button type="button" key={index} aria-label={label} aria-pressed={included} disabled={busy}
          style={{
            top: cellInset(edges.rows[row]), bottom: cellInset(1 - edges.rows[row + 1]),
            left: cellInset(edges.columns[column]), right: cellInset(1 - edges.columns[column + 1]),
          }}
          onClick={() => toggle(index)}><span aria-hidden="true">{included ? '取消选择' : '选择'}</span></button>
      })}
      <ImageGridDividers grid={grid} edges={edges} sourceSize={sourceSize} disabled={busy}
        onChange={(axis, index, position) => setEdges(current => current[axis][index] === position ? current
          : { ...current, [axis]: current[axis].with(index, position) })} />
    </div>
    <div ref={actions} className="canvas-grid-actions" role="group" aria-label="切分操作" data-adjusted={adjusted || undefined}>
      <button type="button" onClick={onCancel}><img src={cancelIcon} alt="" />取消切分</button>
      <div className="canvas-grid-reset-slot" inert={!adjusted} aria-hidden={!adjusted || undefined}>
        <button type="button" onClick={resetGrid} disabled={busy}><img src={resetIcon} alt="" />重置均分</button>
      </div>
      <button type="button" onClick={send} disabled={busy || selected.size === 0} aria-busy={busy || undefined}>
        <img src={sendIcon} alt="" />{busy ? '正在切分' : '发送至画布'}
      </button>
      {message && <span className="canvas-grid-message" role="status">{message}</span>}
    </div>
  </>
}
