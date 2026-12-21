import { useEffect, useRef, useState } from 'react'
import type { ProxyState } from '../serviceRequests'
import { Badge, Close, Field, Icon, Modal, SectionTitle, Segments, Select, Switch } from './controls'
import { capabilities, emptyChannel, findCatalogModel, modelCatalogName, protocols } from './channelData'
import type { Channel, ChannelModel } from './channelData'
import { fetchChannelModels, supportsBatchSelection } from './channelRequests'
import type { ChannelChange } from './channelStorage'
import { serviceAddress, validModelPrice } from './serviceAddress'
import { channelOffset, useChannelDrag } from './useChannelDrag'

export function Channels({ channels, onChange, proxy, loadError }: {
  channels: Channel[]; onChange: (change: ChannelChange) => string | undefined; proxy: ProxyState; loadError?: string
}) {
  const [query, setQuery] = useState('')
  const [enabledOnly, setEnabledOnly] = useState(false)
  const [draft, setDraft] = useState<{ channel: Channel; isNew: boolean } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Channel | null>(null)
  const [saveError, setSaveError] = useState<string>()
  const listError = (draft || pendingDelete ? undefined : saveError) ?? loadError
  const enabled = channels.filter((channel) => channel.enabled).length
  const filtered = channels.filter((channel) => (!enabledOnly || channel.enabled) &&
    [channel.name, channel.protocol, channel.address].some((value) => value.toLowerCase().includes(query.trim().toLowerCase())))

  function applyChange(change: ChannelChange) {
    const error = onChange(change)
    setSaveError(error)
    return !error
  }

  function openEditor(channel: Channel, isNew = false) {
    setSaveError(undefined)
    setDraft({ channel, isNew })
  }

  function moveChannel(id: string, target: string) {
    applyChange((current) => {
      const start = current.findIndex((channel) => channel.id === id)
      const end = current.findIndex((channel) => channel.id === target)
      if (start === end || start < 0 || end < 0) return current
      const reordered = [...current]
      const [channel] = reordered.splice(start, 1)
      reordered.splice(end, 0, channel)
      return reordered
    })
  }
  const drag = useChannelDrag(moveChannel)

  return <>
    <section className="setting-section">
      <SectionTitle description="选择渠道协议，为每个模型指定能力与调用方式。"
        action={<button className="setting-button is-primary" type="button" onClick={() => openEditor(emptyChannel(), true)}><Icon name="add" />新增渠道</button>}>
        已配置渠道 <Badge>{channels.length}</Badge><small className="setting-title-aside">{enabled} 个已启用</small>
      </SectionTitle>
      <div className="setting-channel-filters">
        <label className="setting-search"><Icon name="search" /><input aria-label="搜索渠道名称、协议或地址" type="search" placeholder="搜索渠道名称、协议或地址" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <div role="group" aria-label="渠道筛选" className="setting-channel-tabs">
          <button type="button" aria-pressed={!enabledOnly} onClick={() => setEnabledOnly(false)}>全部 <small>{channels.length}</small></button>
          <button type="button" aria-pressed={enabledOnly} onClick={() => setEnabledOnly(true)}>已启用 <small>{enabled}</small></button>
        </div>
      </div>
      <div ref={drag.list} className={drag.preview ? 'setting-channel-list is-sorting' : 'setting-channel-list'}>
        {drag.preview && <div className="setting-channel-slot" aria-hidden="true"
          style={{ top: drag.preview.slotTop, height: drag.preview.height }} />}
        {filtered.length === 0 && <p className="setting-empty">{channels.length ? '暂无符合条件的渠道' : '暂无渠道。点击「新增渠道」连接模型服务。'}</p>}
        {filtered.map((channel, index) => {
          const offset = channelOffset(index, drag.preview)
          return <article key={channel.id} data-channel-id={channel.id}
            className={'setting-card setting-channel' + (drag.preview?.id === channel.id ? ' is-dragging' : '')}
            style={offset && { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}>
            <button type="button" className="setting-icon-button setting-grip" aria-label={channel.name + '排序，使用上下键移动'} title="拖动排序"
              onPointerDown={(event) => drag.start(event, channel.id)}
              onPointerMove={drag.move} onPointerUp={(event) => drag.finish(event, true)}
              onPointerCancel={(event) => drag.finish(event)} onLostPointerCapture={(event) => drag.finish(event)}
              onKeyDown={(event) => {
                if (drag.preview) {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    drag.finish()
                  }
                  return
                }
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                event.preventDefault()
                const neighbor = filtered[index + (event.key === 'ArrowUp' ? -1 : 1)]
                if (neighbor) moveChannel(channel.id, neighbor.id)
              }}><Icon name="grip" /></button>
            <span className="setting-card-icon"><Icon name={channel.protocol === 'Gemini' ? 'gemini' : 'openai'} /></span>
            <div className="setting-channel-summary">
              <h4><span>{channel.name}</span> <Badge bordered>{channel.protocol}</Badge></h4>
              <p><span>{channel.models.length} 个模型</span><span aria-hidden="true">·</span><span>{channel.address}</span></p>
            </div>
            <div className="setting-channel-actions">
              <Switch label={'启用 ' + channel.name} checked={channel.enabled} onChange={(value) =>
                applyChange((current) => current.map((item) => item.id === channel.id ? { ...item, enabled: value } : item))} />
              <span className="setting-channel-divider" />
              <button type="button" className="setting-button setting-edit-button" aria-label={'编辑 ' + channel.name} onClick={() => openEditor(channel)}><Icon name="edit" />编辑</button>
              <button type="button" className="setting-icon-button" aria-label={'删除 ' + channel.name} onClick={() => {
                setSaveError(undefined)
                setPendingDelete(channel)
              }}><Icon name="trash" /></button>
            </div>
          </article>
        })}
      </div>
      {listError && <p className="setting-note" role="alert">{listError}</p>}
    </section>
    {draft && <ChannelEditor channel={draft.channel} proxy={proxy} isNew={draft.isNew} error={saveError} onClose={() => setDraft(null)} onSave={(channel) => {
      const saved = applyChange((current) => {
        if (draft.isNew) return [...current, channel]
        const existing = current.find((item) => item.id === channel.id)
        if (!existing) throw new Error('此渠道已被删除。')
        if (JSON.stringify(existing) !== JSON.stringify(draft.channel)) throw new Error('此渠道已有更新，请重新打开后再编辑。')
        return current.map((item) => item.id === channel.id ? channel : item)
      })
      if (saved) setDraft(null)
    }} />}
    {pendingDelete && <Modal id="setting-delete" open className="setting-compact-dialog" onClose={() => setPendingDelete(null)}>
      <header className="setting-subheader"><div><h2 id="setting-delete-title">删除渠道？</h2><p>将从当前浏览器移除「{pendingDelete.name}」及其模型配置。</p></div><Close onClose={() => setPendingDelete(null)} label="关闭删除确认" /></header>
      <footer className="setting-subfooter">
        {saveError && <p className="setting-footnote" role="alert">{saveError}</p>}
        <button className="setting-button" type="button" onClick={() => setPendingDelete(null)}>取消</button>
        <button className="setting-button is-primary" type="button" onClick={() => {
          if (applyChange((current) => current.filter((item) => item.id !== pendingDelete.id))) setPendingDelete(null)
        }}>删除</button>
      </footer>
    </Modal>}
  </>
}

function ChannelEditor({ channel, proxy, isNew, error, onClose, onSave }: {
  channel: Channel; proxy: ProxyState; isNew: boolean; error?: string; onClose: () => void; onSave: (channel: Channel) => void
}) {
  const [draft, setDraft] = useState(() => ({ ...channel, models: channel.models.map(model => {
    if (model.catalogName !== undefined) return model
    const catalogName = modelCatalogName(model)
    const oldProName = model.id === 'gemini-3-pro-image-preview' && model.name === 'Nano Banana Pro'
    const name = !model.name.trim() || model.name === model.id || oldProName ? catalogName : model.name
    return { ...model, name, catalogName }
  }) }))
  const [showKey, setShowKey] = useState(false)
  const [picker, setPicker] = useState(false)
  const [validation, setValidation] = useState('')
  const batchSizeOptions = [
    { value: '', label: '协议默认' },
    { value: '0', label: '张数不确定' },
    { value: '1', label: '固定 1 张' },
    ...(supportsBatchSelection(draft)
      ? [2, 3, 4, 5, 6, 7, 8].map(size => ({ value: String(size), label: `可指定，最多 ${size} 张` }))
      : []),
  ]

  function updateModel(id: string, changes: Partial<ChannelModel>) {
    setDraft((previous) => ({ ...previous, models: previous.models.map((model) => model.id === id ? { ...model, ...changes } : model) }))
  }

  return <>
    <Modal id="setting-editor" open className="setting-editor-dialog" onClose={onClose}>
      <header className="setting-subheader">
        <span className="setting-card-icon"><Icon name="editorChannel" /></span><div><h2 id="setting-editor-title">{isNew ? '新增渠道' : '编辑渠道'}</h2><p>{channel.name || '连接模型服务'}</p></div>
        <Close onClose={onClose} icon="editorClose" label="关闭渠道编辑" />
      </header>
      <form id="setting-channel-form" noValidate onInput={() => setValidation('')} className="setting-scroll setting-editor-body" onSubmit={(event) => {
        event.preventDefault()
        const name = draft.name.trim()
        const address = draft.address.trim()
        if (!name) return setValidation('请输入渠道名称，不能只填空格。')
        if (!serviceAddress(address)) return setValidation('请填写完整的 http:// 或 https:// 地址，不要带账号、密码、查询参数或锚点。')
        if (!event.currentTarget.checkValidity() || draft.models.some(model => !validModelPrice(model.price))) {
          return setValidation('单张价格请填 0 或正数，也可以留空。')
        }
        setValidation('')
        onSave({ ...draft, name, address })
      }}>
        <section>
          <SectionTitle description="填写服务商提供的接口信息，选择对应的调用协议。">连接配置</SectionTitle>
          <div className="setting-card setting-channel-form">
            <div className="setting-field-split">
              <Field label="渠道名称 *"><input className="setting-input" value={draft.name} required placeholder="输入渠道名称" onChange={(event) => {
                const name = event.currentTarget.value
                setDraft((current) => ({ ...current, name }))
              }} /></Field>
              <div className="setting-field"><span>协议</span><Select label="协议" arrow="editorDown" options={protocols} value={draft.protocol}
                onChange={(protocol) => setDraft((current) => ({ ...current, protocol }))} /></div>
            </div>
            <Field label="接口地址 *" note="填写真实服务地址；使用本地代理时，也无需在此修改。">
              <input className="setting-input" required type="url" placeholder="https://api.example.com/v1" value={draft.address} onChange={(event) => {
                const address = event.currentTarget.value
                setDraft((current) => ({ ...current, address }))
              }} />
            </Field>
            <div className="setting-field">
              <label className="setting-with-icon" htmlFor="setting-channel-key">API Key <Icon name="editorLock" /></label>
              <div className="setting-key-input">
                <input className="setting-input" id="setting-channel-key" type={showKey ? 'text' : 'password'} autoComplete="off" placeholder="输入服务商提供的 API Key" value={draft.key} onChange={(event) => {
                  const key = event.currentTarget.value
                  setDraft((current) => ({ ...current, key }))
                }} />
                <button type="button" className="setting-icon-button" aria-label={showKey ? '隐藏 API Key' : '显示 API Key'} aria-pressed={showKey} onClick={() => setShowKey(!showKey)}><Icon name="eyeOff" /></button>
              </div>
              <small>保存渠道后，密钥会保留在当前浏览器。</small>
            </div>
          </div>
        </section>
        <section className="setting-section">
          <SectionTitle description="设置显示名称、模型能力和单张价格。"
            action={<button type="button" className="setting-button" onClick={() => setPicker(true)}><Icon name="pickModel" />选择模型</button>}>渠道模型 <Badge>{draft.models.length}</Badge></SectionTitle>
          <div className="setting-model-table">
            {draft.models.length === 0 && <p className="setting-card setting-empty">暂无模型</p>}
            {draft.models.map((model) => <div className="setting-card setting-model-row" key={model.id}>
              <label className="setting-field setting-model-name"><small title={model.id}>{model.id}</small>
                <input className="setting-input" aria-label={model.id + ' 显示名称'} value={model.name} onChange={(event) => updateModel(model.id, { name: event.target.value })} />
              </label>
              <div className="setting-model-config">
                <span className="setting-model-config-label">{model.capability === '生图' ? '单次出图能力 · 计费与模态' : '计费与模态'}</span>
                <div className="setting-model-controls">
                  {model.capability === '生图' && <Select label={model.id + ' 单次出图能力'} arrow="editorDown" placeholder="协议默认"
                    options={batchSizeOptions} value={String(model.maxBatchSize ?? '')}
                    onChange={value => updateModel(model.id, { maxBatchSize: value === '' ? undefined : Number(value) })} />}
                  <label className="setting-input-suffix"><input className="setting-input" type="number" min="0" step="any" aria-label={model.id + ' 单张价格'} placeholder="填写价格" value={model.price ?? ''} onChange={(event) => updateModel(model.id, { price: event.target.value })} /><span>元/张</span></label>
                  <Segments label={model.id + ' 模型能力'} value={model.capability} options={capabilities}
                    onChange={(capability) => updateModel(model.id, { capability, capabilityOverride: true })} />
                </div>
              </div>
              <div className="setting-model-actions">
                <button type="button" className="setting-icon-button" aria-label={'移除模型 ' + model.id} onClick={() => setDraft({ ...draft, models: draft.models.filter((item) => item.id !== model.id) })}><Icon name="removeModel" /></button>
              </div>
            </div>)}
          </div>
        </section>
      </form>
      <footer className="setting-subfooter">
        {validation || error ? <p className="setting-footnote" role="alert">{validation || error}</p>
          : <p className="setting-footnote"><Icon name="editorShield" />渠道配置保存在当前浏览器。</p>}
        <button className="setting-button" type="button" onClick={onClose}>取消</button>
        <button className="setting-button is-primary" type="submit" form="setting-channel-form">保存渠道</button>
      </footer>
    </Modal>
    {picker && <ModelPicker channel={draft} proxy={proxy} onClose={() => setPicker(false)} onConfirm={(models) => {
      setDraft({ ...draft, models })
      setPicker(false)
    }} />}
  </>
}

function ModelPicker({ channel, proxy, onClose, onConfirm }: {
  channel: Channel; proxy: ProxyState; onClose: () => void; onConfirm: (values: ChannelModel[]) => void
}) {
  const { protocol, models: initial } = channel
  const [selected, setSelected] = useState(() => new Map(initial.map((model) => [model.id, model])))
  const [manual, setManual] = useState<ChannelModel[]>([])
  const [remote, setRemote] = useState<ChannelModel[]>()
  const [query, setQuery] = useState('')
  const [customId, setCustomId] = useState('')
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef<AbortController>(null)
  const models = new Map((remote ?? []).map(model => [model.id, model]))
  for (const model of [...initial, ...manual, ...selected.values()]) {
    if (!models.has(model.id)) models.set(model.id, model)
  }
  const visible = [...models.values()].filter(model =>
    (modelCatalogName(model) + ' ' + model.id).toLowerCase().includes(query.trim().toLowerCase()))

  useEffect(() => () => request.current?.abort(), [])

  async function loadModels() {
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setStatus('正在请求渠道模型列表…')
    try {
      const models = await fetchChannelModels(channel, proxy, controller.signal)
      if (controller.signal.aborted) return
      setRemote(models)
      setQuery('')
      setStatus(`从渠道取得 ${models.length} 个模型${proxy.enabled ? '（经本地代理）' : ''}。`)
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : '获取可用模型失败。')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  function addModel() {
    const id = customId.trim()
    if (!id) return
    const existing = models.get(id)
    const model: ChannelModel = existing ?? findCatalogModel(id) ?? { id, name: id, capability: '生图' }
    if (!existing) setManual((previous) => [...previous, model])
    setSelected((previous) => new Map(previous).set(id, model))
    setQuery('')
    setCustomId('')
    setStatus('已选中 ' + id)
  }

  return <Modal id="setting-model-picker" open className="setting-picker-dialog" onClose={onClose}>
    <header className="setting-subheader"><div><h2 id="setting-model-picker-title">选择模型</h2><p>{protocol} · 从渠道获取列表，或手动添加模型 ID。</p></div>
      <Close onClose={onClose} icon="pickerClose" label="关闭模型选择" /></header>
    <div className="setting-scroll setting-picker-body">
      <div className="setting-model-search">
        <label className="setting-search"><Icon name="pickerSearch" /><input type="search" aria-label="搜索模型名称或 ID" placeholder="搜索模型名称或 ID" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <button className="setting-button" type="button" disabled={loading} onClick={() => void loadModels()}><Icon name="pickerRefresh" />{loading ? '获取中…' : '获取可用模型'}</button>
      </div>
      <p className="setting-picker-note" role="status">{status || '填写渠道接口地址后可获取模型，也可手动添加模型 ID。'}</p>
      <div className="setting-picker-list">
        {!visible.length && <p className="setting-empty">{models.size ? '没有找到匹配的模型' : '暂无模型'}</p>}
        {visible.map((model) => <label className="setting-picker-row" key={model.id}>
          <input type="checkbox" checked={selected.has(model.id)} onChange={(event) => setSelected((previous) => {
            const next = new Map(previous)
            if (event.target.checked) next.set(model.id, model)
            else next.delete(model.id)
            return next
          })} />
          <span>{modelCatalogName(model)}<small>{model.id}</small></span><Badge bordered>{model.capability}</Badge>
        </label>)}
      </div>
      <form className="setting-picker-add" onSubmit={(event) => { event.preventDefault(); addModel() }}>
        <h3>手动添加模型</h3>
        <div className="setting-model-search"><input className="setting-input" aria-label="输入模型 ID" placeholder="输入模型 ID" value={customId} onChange={(event) => setCustomId(event.target.value)} />
          <button type="submit" className="setting-button" disabled={!customId.trim()}><Icon name="pickerAdd" />添加</button></div>
        <p>模型 ID 需与服务商提供的标识完全一致。</p>
      </form>
    </div>
    <footer className="setting-subfooter"><p className="setting-footnote">已选 {selected.size} 个模型{remote ? ' · 渠道目录' : ''}</p>
      <button className="setting-button" type="button" onClick={onClose}>取消</button>
      <button className="setting-button is-primary" type="button" onClick={() => onConfirm([...selected.keys()].map(id => {
        const model = models.get(id)!
        return { ...model, catalogName: modelCatalogName(model) }
      }))}>确认选择</button></footer>
  </Modal>
}
