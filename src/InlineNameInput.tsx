import { useLayoutEffect, useRef, useState } from 'react'

export function InlineNameInput({ name, label, className, onFinish }: {
  name: string
  label: string
  className: string
  onFinish: (value?: string, restoreFocus?: boolean) => void
}) {
  const [value, setValue] = useState(name)
  const input = useRef<HTMLInputElement>(null)
  const finished = useRef(false)

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])

  function finish(save: boolean, restoreFocus = false) {
    if (finished.current) return
    finished.current = true
    onFinish(save ? value.trim() : undefined, restoreFocus)
  }

  return <input ref={input} className={className} type="text" aria-label={label} maxLength={48} autoComplete="off" value={value}
    onChange={(event) => setValue(event.currentTarget.value)}
    onClick={(event) => event.stopPropagation()}
    onContextMenu={(event) => event.stopPropagation()}
    onBlur={() => finish(true)}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return
      event.preventDefault()
      if (event.key === 'Escape' || value.trim()) finish(event.key === 'Enter', true)
    }} />
}
