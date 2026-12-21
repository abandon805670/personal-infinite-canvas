import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { ImageSize, ImageSource } from './projects'
import undoIcon from './assets/image-card/annotation-undo.svg'
import redoIcon from './assets/image-card/annotation-redo.svg'
import saveIcon from './assets/image-card/annotation-save.svg'

type EditedImage = { blob: Blob; size: ImageSize }
export type SaveImageEdit = (blob: Blob, size: ImageSize) => boolean

export function useImageEditSave(source: ImageSource | undefined, onSave: SaveImageEdit, retryMessage: string) {
  const pending = useRef<AbortController>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    setSaving(false)
    setError('')
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [source])

  async function save(render: (signal: AbortSignal) => Promise<EditedImage>) {
    if (!source || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setSaving(true)
    setError('')
    try {
      const { blob, size } = await render(controller.signal)
      controller.signal.throwIfAborted()
      if (!onSave(blob, size)) throw new Error('无法添加图片卡片。')
    } catch (failure) {
      if (!controller.signal.aborted) {
        const reason = failure instanceof Error && !(failure instanceof DOMException) ? failure.message : '无法合成原图。'
        setError(reason + ' ' + retryMessage)
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setSaving(false)
      }
    }
  }

  return { pending, saving, error, setError, save }
}

export function ImageEditActions({ active = true, canUndo, canRedo, canSave, saving, onHistory, onSave }: {
  active?: boolean; canUndo: boolean; canRedo: boolean; canSave: boolean; saving: boolean
  onHistory: (delta: -1 | 1) => void; onSave: () => void
}) {
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'z' || document.querySelector('dialog[open], #popover.is-open')) return
    event.preventDefault()
    if (!saving && (event.shiftKey ? canRedo : canUndo)) onHistory(event.shiftKey ? 1 : -1)
  })
  useEffect(() => {
    if (!active) return
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [active])

  return <>
    <span className="canvas-annotation-divider" aria-hidden="true" />
    <div className="canvas-annotation-history">
      <button type="button" aria-label="撤销" disabled={saving || !canUndo} onClick={() => onHistory(-1)}><img src={undoIcon} alt="" /></button>
      <button type="button" aria-label="重做" disabled={saving || !canRedo} onClick={() => onHistory(1)}><img src={redoIcon} alt="" /></button>
    </div>
    <span className="canvas-annotation-divider" aria-hidden="true" />
    <button type="button" className="canvas-annotation-save" disabled={saving || !canSave} aria-busy={saving || undefined}
      onClick={onSave}><img src={saveIcon} alt="" />{saving ? '保存中' : '保存'}</button>
  </>
}
