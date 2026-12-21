import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { clearRequestLogs, getRequestLogs, subscribeRequestLogs } from '../requestLogStore'
import type { RequestEntry } from '../requestLogStore'
import { remoteTaskStatus, requestSummary, statusLabels } from '../requestLog'
import { fetchLoggedOriginal, loggedOriginals } from '../imageRecovery'
import { downloadOriginalImage } from '../imageDownload'
import { useImageModels } from './imageModels'
import { Badge, Close, Icon, Modal, SectionTitle, Select } from './controls'

const statusOptions = [{ value: '', label: '全部状态' },
  ...Object.entries(statusLabels).map(([value, label]) => ({ value, label }))]
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function duration(ms: number) {
  if (ms < 1000) return Math.max(0, ms) + ' ms'
  return (ms / 1000).toFixed(1) + ' s'
}

function Elapsed({ entry }: { entry: RequestEntry }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (entry.finishedAt || !['running', 'saving', 'paused', 'recovering'].includes(entry.status)) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [entry.status, entry.finishedAt])
  if (!entry.finishedAt && !['running', 'saving', 'paused', 'recovering'].includes(entry.status)) return <>耗时未知</>
  return <>{duration((entry.finishedAt ?? now) - entry.startedAt)}</>
}

function formatNames(formats?: string[]) {
  if (!formats?.length) return ''
  const names = formats.map(value => value === 'image/svg+xml' ? 'SVG' : value.replace(/^image\//, '').toUpperCase())
  return [...new Set(names)].map(name => name + ' × ' + names.filter(n => n === name).length).join('、')
}

function RecoverOriginals({ entry }: { entry: RequestEntry }) {
  const models = useImageModels()
  const [busy, setBusy] = useState<number>()
  const [notice, setNotice] = useState('')
  const originals = loggedOriginals(entry)
  if (!originals.length) return null
  async function download(position: number) {
    setBusy(position)
    setNotice('')
    try {
      const blob = await fetchLoggedOriginal(entry, position, models)
      await downloadOriginalImage({ id: entry.id + '-' + position, blob }, entry.canvas + '-原图', position + 1)
      setNotice('第 ' + (position + 1) + ' 张已交给浏览器下载。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '原图暂时无法取回。')
    } finally { setBusy(undefined) }
  }
  return <div className="setting-log-recover">
    <div>卡藏已出图。可按原任务下载到电脑，不会重新生成。</div>
    {originals.map((_, position) => <button type="button" key={position} className="setting-button is-outline"
      disabled={busy !== undefined} onClick={() => void download(position)}>
      <Icon name="download" />{busy === position ? '正在取回…' : '取回第 ' + (position + 1) + ' 张原图'}
    </button>)}
    {notice && <div role="status">{notice}</div>}
  </div>
}

function LogDetails({ entry }: { entry: RequestEntry }) {
  const [copied, setCopied] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(''), 2400)
    return () => window.clearTimeout(timer)
  }, [copied])
  const facts: Record<string, string> = {
    所属画布: entry.canvas, 任务类型: entry.kind, 渠道: entry.channel, 接口协议: entry.protocol,
    参考图: entry.references + ' 张', 请求方式: entry.transport ?? '尚未提交',
    ...(entry.resolution ? { 宽高比: entry.ratio!, 分辨率: entry.resolution,
      生成数量: entry.kind === '图层拆分' ? '保留全部图层' : entry.target + ' 张' } : {}),
    ...entry.options,
  }
  const result = [
    entry.issue, formatNames(entry.formats), entry.characters !== undefined ? '文本长度 ' + entry.characters + ' 个字符' : '',
  ].filter(Boolean).join('\n')
  const callLines = entry.calls?.map((call, index) => [
    ['第 ' + (index + 1) + ' 次', timeFormat.format(call.startedAt), call.http ? 'HTTP ' + call.http : '',
      call.duration !== undefined ? duration(call.duration) : '请求中'].filter(Boolean).join(' · '),
    call.remoteId && ['卡藏任务 ID ' + call.remoteId, remoteTaskStatus(call)].filter(Boolean).join(' · '),
    [call.requested ? 'n = ' + call.requested : '', call.received !== undefined ? '渠道返回 ' + call.received + ' 张' : '',
      call.code, call.error].filter(Boolean).join(' · '),
  ].filter(Boolean).join('\n')) ?? []
  const response = [result, ...callLines].filter(Boolean).join('\n\n')
  const start = new Date(entry.startedAt).toLocaleString('zh-CN', { hour12: false })
  async function copy() {
    const text = [
      entry.model + ' · ' + statusLabels[entry.status] + ' · ' + start,
      '模型 ID　' + entry.modelId, '任务 ID　' + entry.id,
      entry.finishedAt && '总耗时　' + duration(entry.finishedAt - entry.startedAt),
      ...Object.entries(facts).map(([name, value]) => name + '　' + value),
      '结果　' + requestSummary(entry), '提示词\n' + entry.prompt,
      entry.parameters && '请求参数\n' + entry.parameters, response && '返回信息\n' + response,
    ].filter(Boolean).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopied('已复制')
    } catch { setCopied('复制失败') }
  }

  return <div className="setting-log-details">
    <div className="setting-inline">
      <span className="setting-with-icon"><Icon name="clock" />{start}</span>
      <button type="button" className="setting-text-button" aria-label="复制日志" onClick={() => void copy()}><Icon name="copy" />
        <span role="status">{copied || '复制日志'}</span>
      </button>
    </div>
    <dl>
      {Object.entries(facts).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      <div className="is-wide"><dt>模型 ID</dt><dd>{entry.modelId}</dd></div>
      <div className="is-wide"><dt>任务 ID</dt><dd>{entry.id}</dd></div>
    </dl>
    <RecoverOriginals entry={entry} />
    <details open={entry.status === 'failed' || entry.status === 'partial'}>
      <summary>返回信息{callLines.length > 0 && <Badge>{callLines.length} 次调用</Badge>}<Icon name="storageArrow" /></summary>
      <pre className="setting-scroll">{response || (entry.status === 'running' ? '等待返回' : '暂无返回信息')}</pre>
    </details>
    <details><summary>提示词<Icon name="storageArrow" /></summary><pre className="setting-scroll">{entry.prompt || '未填写'}</pre></details>
    <details><summary>请求参数<Icon name="storageArrow" /></summary>
      <pre className="setting-scroll">{entry.parameters || '未构造请求'}</pre>
    </details>
  </div>
}

function LogRow({ entry }: { entry: RequestEntry }) {
  const [expanded, setExpanded] = useState(false)
  const row = useRef<HTMLElement>(null)
  useEffect(() => {
    if (expanded) row.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  const id = useId()
  const date = new Date(entry.startedAt)
  const today = date.toDateString() === new Date().toDateString()
  const brief = [entry.channel, entry.kind, entry.resolution].filter(Boolean).join(' · ')
  return <article ref={row} className="setting-card setting-log-row" data-status={entry.status}>
    <button type="button" className="setting-log-toggle" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
      onClick={() => setExpanded(!expanded)}>
      <span className="setting-card-icon"><Icon name={entry.protocol === 'Gemini' ? 'gemini' : 'openai'} /></span>
      <span className="setting-log-info">
        <span><strong title={entry.model}>{entry.model || entry.modelId}</strong>
          <span className="setting-log-status">{statusLabels[entry.status]}</span></span>
        <small title={brief}>{brief}</small>
        <small>{requestSummary(entry)}</small>
      </span>
      <span className="setting-log-time">
        <time dateTime={date.toISOString()}>{!today && date.getMonth() + 1 + '/' + date.getDate() + ' '}{timeFormat.format(date)}</time>
        <small><Elapsed entry={entry} /></small>
      </span>
      <span className={'setting-db-arrow' + (expanded ? '' : ' is-collapsed')}><Icon name="storageArrow" /></span>
    </button>
    {expanded && <div id={id}><LogDetails entry={entry} /></div>}
  </article>
}

export function RequestLogs() {
  const { entries, loading, storageError } = useSyncExternalStore(subscribeRequestLogs, getRequestLogs)
  const [status, setStatus] = useState('')
  const [channel, setChannel] = useState('')
  const [search, setSearch] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [limit, setLimit] = useState(30)
  const channels = [...new Set(entries.map(item => item.channel))]
  const query = search.trim().toLowerCase()
  const filtered = entries.filter(item => (!status || status === item.status) && (!channel || channel === item.channel)
    && [item.model, item.modelId, item.canvas].some(value => value.toLowerCase().includes(query)))
  const filtering = !!(query || channel || status)
  function reset() {
    setSearch('')
    setChannel('')
    setStatus('')
    setLimit(30)
  }

  return <section className="setting-section setting-logs">
    <SectionTitle action={<button type="button" className="setting-button is-outline" disabled={!entries.length} onClick={() => setConfirm(true)}>
      <Icon name="trash" />清空日志</button>}>
      生成记录 <Badge>{filtering ? filtered.length + ' / ' + entries.length : entries.length}</Badge>
    </SectionTitle>
    <div className="setting-log-filters">
      <label className="setting-search"><Icon name="search" />
        <input type="search" aria-label="搜索模型或画布" placeholder="搜索模型或画布" value={search}
          onChange={event => { setSearch(event.target.value); setLimit(30) }} /></label>
      <Select label="筛选状态" value={status} options={statusOptions} onChange={value => { setStatus(value); setLimit(30) }} />
      <Select label="筛选渠道" value={channel} options={[{ value: '', label: '全部渠道' }, ...channels]}
        onChange={value => { setChannel(value); setLimit(30) }} />
    </div>
    {storageError && <p className="setting-config-error" role="alert">无法读写本地日志。当前页面仍可查看本次记录。</p>}
    {filtered.length ? <div className="setting-channel-list">
      {filtered.slice(0, limit).map(entry => <LogRow entry={entry} key={entry.id} />)}
      {filtered.length > limit && <button type="button" className="setting-button is-outline" onClick={() => setLimit(limit + 30)}>加载更多</button>}
    </div> : <div className="setting-card setting-log-empty" role="status">
      <span className="setting-card-icon"><Icon name="history" /></span>
      <h4>{loading ? '正在读取日志…' : entries.length ? '没有符合条件的记录' : '暂无请求记录'}</h4>
      {!loading && (entries.length
        ? <button type="button" className="setting-text-button" onClick={reset}>重置筛选</button>
        : <p>在画布中生成图片或文本后，记录会显示在这里。</p>)}
    </div>}
    <p className="setting-note"><Icon name="shield" /><span>仅在当前浏览器保留最近 500 条记录。日志包含提示词，不含 API Key 和图片内容。</span></p>
    {confirm && <Modal open id="clear-request-logs" className="setting-card-dialog setting-export-dialog" onClose={() => setConfirm(false)}>
      <header className="setting-card-dialog-header"><h2 id="clear-request-logs-title">清空请求日志？</h2>
        <Close label="关闭确认窗口" onClose={() => setConfirm(false)} /></header>
      <p>将删除所有画布的 {entries.length} 条请求记录，清空后无法恢复。画布内容和正在进行的任务不受影响。</p>
      <footer className="setting-subfooter">
        <button type="button" className="setting-button is-outline" onClick={() => setConfirm(false)}>取消</button>
        <button type="button" className="setting-button is-primary" onClick={() => {
          void clearRequestLogs()
          reset()
          setConfirm(false)
        }}>确认清空</button>
      </footer>
    </Modal>}
  </section>
}
