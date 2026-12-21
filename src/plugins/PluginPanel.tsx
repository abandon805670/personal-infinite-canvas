import { useEffect, useRef, useState } from 'react'
import { inspectPlugin } from './canvasPlugins'
import type { InstalledPlugin } from './canvasPlugins'
import copyIcon from '../assets/image-card/result-duplicate.svg'
import './plugin-panel.css'

const authoringPrompt = `请为我的「无限画布」编写一个可通过「插件 → 从文件安装」直接导入的 JavaScript 插件。交付一个完整的 UTF-8 .canvas.js 文件，并在文件中调用一次 definePlugin({ apiVersion: 1, id, name, version, description, run(canvas) { … } })。id 使用唯一的小写英文标识，name 和 description 使用中文，version 使用字符串。
run(canvas) 是同步函数。canvas.name 是画布名称，canvas.center 是当前视口中心，canvas.nodes 是节点数组。每个节点含 id、type、name、x、y、width、height，type 的值为「图片」「文本」「视频」「音频」，文本节点还提供正文 text。坐标使用画布节点坐标系。
通过 run 返回操作数组来修改画布。{ type: 'addText', name, text, x, y } 创建文本卡片，{ type: 'moveNode', id, x, y } 移动已有节点，[] 表示无需修改。请使用标准同步 JavaScript 和上述接口，处理空画布及没有匹配节点的情况。如果需求超出现有接口，请指出缺少的能力并给出可行方案。交付时附上建议文件名、完整代码和一句运行效果说明。

我的插件需求是【在这里填写希望插件完成的功能】。`

interface Props {
  installed: InstalledPlugin[]
  canvasOpen: boolean
  onInstall: (plugin: InstalledPlugin) => Promise<void>
  onRemove: (id: string) => Promise<void>
  onRun: (plugin: InstalledPlugin, signal: AbortSignal) => Promise<string>
}

export function PluginPanel({ installed, canvasOpen, onInstall, onRemove, onRun }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const task = useRef<AbortController>(null)
  const [busy, setBusy] = useState<string>()
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>()
  const [copyStatus, setCopyStatus] = useState<'copied' | 'manual'>()
  const copyTimer = useRef<number>(undefined)
  useEffect(() => () => {
    task.current?.abort()
    window.clearTimeout(copyTimer.current)
  }, [])

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(authoringPrompt)
      if (!input.current) return
      window.clearTimeout(copyTimer.current)
      setCopyStatus('copied')
      copyTimer.current = window.setTimeout(() => setCopyStatus(undefined), 3000)
    } catch {
      window.clearTimeout(copyTimer.current)
      if (input.current) setCopyStatus('manual')
    }
  }

  async function perform(key: string, action: (signal: AbortSignal) => Promise<string>) {
    if (task.current) return
    const controller = new AbortController()
    task.current = controller
    setBusy(key)
    setNotice(undefined)
    try {
      const text = await action(controller.signal)
      if (!controller.signal.aborted) setNotice({ text })
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ text: error instanceof Error ? error.message : '操作失败，请重试。', error: true })
    } finally {
      if (!controller.signal.aborted) setBusy(undefined)
      task.current = null
    }
  }

  async function install(source: string, signal: AbortSignal) {
    const plugin = await inspectPlugin(source, signal)
    signal.throwIfAborted()
    if (installed.some(item => item.id === plugin.id)) throw new Error('相同 ID 的插件已安装，如需替换请先卸载。')
    await onInstall(plugin)
    return `已安装「${plugin.name}」。`
  }

  return <>
    <div className="plugin-panel-head">
      <h2 id="plugins-heading">插件</h2>
      <button className="plugin-button" type="button" disabled={!!busy} onClick={() => input.current?.click()}>
        {busy === 'file' ? '正在安装…' : '从文件安装'}
      </button>
      <input ref={input} aria-label="选择画布插件文件" type="file" accept=".js" hidden onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void perform('file', async signal => {
          if (file.size > 256 * 1024) throw new Error('插件文件大小上限为 256 KB。')
          return install(await file.text(), signal)
        })
      }} />
    </div>
    <section className="plugin-section" aria-labelledby="installed-plugins-heading">
      <h3 id="installed-plugins-heading">已安装</h3>
      {!installed.length && <p className="plugin-empty">暂无已安装的插件</p>}
      {installed.map(plugin => <div className="plugin-item" key={plugin.id}>
        <div className="plugin-title"><strong>{plugin.name}</strong><small>{plugin.version}</small></div>
        {plugin.description && <p>{plugin.description}</p>}
        <div className="plugin-actions">
          <button className="plugin-button" type="button" disabled={!canvasOpen || !!busy}
            aria-label={'运行' + plugin.name} onClick={() => void perform('run:' + plugin.id, signal => onRun(plugin, signal))}>
            {busy === 'run:' + plugin.id ? '运行中…' : '运行'}
          </button>
          <button className="plugin-remove" type="button" disabled={!!busy} aria-label={'卸载' + plugin.name}
            onClick={() => void perform('remove:' + plugin.id, async () => {
              await onRemove(plugin.id)
              return `已卸载「${plugin.name}」。`
            })}>卸载</button>
        </div>
      </div>)}
      {!!installed.length && !canvasOpen && <p className="plugin-notice">打开一张画布即可运行插件。</p>}
      {notice && <p className="plugin-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </section>
    <footer className="plugin-footer">
      <span className="plugin-copy-status" role="status">{copyStatus === 'copied' ? '已复制，让 AI 补充' : ''}</span>
      <button type="button" className="plugin-author" onClick={() => void copyPrompt()}>
        <img src={copyIcon} alt="" width="20" height="20" />AI帮我写插件
      </button>
      {copyStatus === 'manual' && <label className="plugin-manual-copy">
        请手动复制提示词
        <textarea readOnly value={authoringPrompt} onFocus={event => event.currentTarget.select()} />
      </label>}
    </footer>
  </>
}
