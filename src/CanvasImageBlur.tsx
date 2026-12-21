import { useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, RefObject } from 'react'
import { ImageEditActions, useImageEditSave } from './ImageEditActions'
import type { SaveImageEdit } from './ImageEditActions'
import { drawGaussianBlur, renderEditedPng } from './imageEdit'
import type { ImageSource } from './projects'
import blurActiveIcon from './assets/image-card/blur-active.svg'
import blurRadiusIcon from './assets/image-card/blur-radius.svg'

export const defaultBlurRadius = 0
const initialHistory = { values: [defaultBlurRadius], index: 0 }

export function CanvasImageBlur({ source, card, radius, onRadiusChange, onSave }: {
  source?: ImageSource; card: RefObject<HTMLElement | null>; radius: number
  onRadiusChange: (radius: number) => void; onSave: SaveImageEdit
}) {
  const [history, setHistory] = useState(initialHistory)
  const [adjusted, setAdjusted] = useState(false)
  const pointer = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const { pending, saving, error, setError, save: saveImage } = useImageEditSave(source, onSave, '模糊设置已保留，可再次保存。')

  useLayoutEffect(() => {
    pointer.current = null
    setDragging(false)
    if (source) {
      setHistory(initialHistory)
      setAdjusted(false)
    }
  }, [source])

  function commit(value: number) {
    setHistory((previous) => previous.values[previous.index] === value ? previous : {
      values: [...previous.values.slice(0, previous.index + 1), value], index: previous.index + 1,
    })
  }

  function begin(event: PointerEvent<HTMLInputElement>) {
    if (event.button !== 0 || pointer.current !== null || pending.current) return
    pointer.current = event.pointerId
    event.currentTarget.setPointerCapture(event.pointerId)
    setAdjusted(true)
    setDragging(true)
  }

  function finish(event: PointerEvent<HTMLInputElement>) {
    if (pointer.current !== event.pointerId) return
    pointer.current = null
    setDragging(false)
    if (event.type === 'pointerup') commit(event.currentTarget.valueAsNumber)
    else onRadiusChange(history.values[history.index])
  }

  function changeHistory(delta: -1 | 1) {
    const index = history.index + delta
    if (pointer.current !== null || pending.current || index < 0 || index >= history.values.length) return
    setHistory({ ...history, index })
    setAdjusted(true)
    setError('')
    onRadiusChange(history.values[index])
  }

  function save() {
    if (!source || pointer.current !== null) return
    const image = card.current?.querySelector<HTMLImageElement>('.canvas-image-placeholder > .canvas-image-result')
    if (!image) {
      setError('无法读取当前图片，请重试。')
      return
    }
    // CSS blur uses card-local pixels. Convert using the untransformed cover size, independent of canvas zoom.
    const style = getComputedStyle(image)
    const width = parseFloat(style.width)
    const height = parseFloat(style.height)
    void saveImage((signal) => renderEditedPng(source, image, signal, (context, base) => {
      const scale = Math.max(width / base.naturalWidth, height / base.naturalHeight)
      if (!(scale > 0)) throw new Error('无法读取预览尺寸。')
      return drawGaussianBlur(context, base, radius / scale)
    }))
  }

  return <>
    <span className="canvas-annotation-divider" aria-hidden="true" />
    <div className="canvas-blur-active" title="高斯模糊"><img src={blurActiveIcon} alt="高斯模糊" /></div>
    <span className="canvas-annotation-divider" aria-hidden="true" />
    <label className="canvas-blur-radius">
      <img src={blurRadiusIcon} alt="" />
      <span className="canvas-blur-slider" data-initial={!adjusted || undefined}>
        <input className="canvas-editor-range" type="range" aria-label="模糊半径" min="0" max="6" step="0.1" value={radius}
          disabled={saving} onPointerDown={begin} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
          onChange={(event) => {
            const value = event.target.valueAsNumber
            setAdjusted(true)
            setError('')
            onRadiusChange(value)
            if (pointer.current === null) commit(value)
          }} />
      </span>
      <span className="canvas-blur-value" aria-hidden="true">{radius}</span>
    </label>
    <ImageEditActions active={Boolean(source)} canUndo={!dragging && history.index > 0}
      canRedo={!dragging && history.index < history.values.length - 1} canSave={Boolean(source) && !dragging}
      saving={saving} onHistory={changeHistory} onSave={save} />
    {error && <div className="canvas-download-notice" role="alert">{error}</div>}
  </>
}
