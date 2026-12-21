import { useEffect, useRef, useState } from 'react'
import { Badge, Field, Icon, SectionTitle, Switch } from './controls'
import type { IconName } from './icons'
import { readWorkspaceStats, workspaceDatabaseName, workspaceDatabaseVersion, workspaceImagesStore, workspaceStore } from '../workspaceStorage'
import { defaultProxyAddress, proxyCommand, testLocalProxy } from '../serviceRequests'
import type { ProxyState } from '../serviceRequests'
import { davStorageKey, hasLegacyDavSettings } from './davStorage'

type ProxyStatus = { kind: 'testing' | 'success' | 'error' | 'warning'; message: string }

export function ProxySettings({ value, onChange }: { value: ProxyState; onChange: (value: ProxyState) => void }) {
  const [status, setStatus] = useState<ProxyStatus | null>(null)
  const [copied, setCopied] = useState(false)
  const [code, setCode] = useState('')
  const [testing, setTesting] = useState(false)
  const request = useRef<AbortController>(null)

  useEffect(() => () => request.current?.abort(), [])

  function change(next: ProxyState) {
    request.current?.abort()
    if (next.address !== value.address) setCode('')
    setTesting(false)
    setStatus(null)
    onChange(next)
  }

  async function checkConnection() {
    const controller = new AbortController()
    request.current = controller
    setTesting(true)
    setStatus({ kind: 'testing', message: '正在连接本地代理…' })
    try {
      const { version } = await testLocalProxy(value.address, controller.signal, code)
      if (!controller.signal.aborted) setCode('')
      if (!controller.signal.aborted) setStatus({
        kind: 'success', message: version ? `连接成功 · Canvas Proxy v${version}` : '本地代理连接成功。',
      })
    } catch (error) {
      if (!controller.signal.aborted) setStatus({
        kind: 'error', message: error instanceof Error ? error.message : '连接本地代理失败。',
      })
    } finally {
      if (!controller.signal.aborted) setTesting(false)
    }
  }

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(proxyCommand)
      setCopied(true)
    } catch {
      setStatus({ kind: 'warning', message: '可以选中上方命令并手动复制。' })
    }
  }

  return <>
    <section className="setting-section">
      <SectionTitle>代理服务</SectionTitle>
      <div className="setting-card setting-proxy-service">
        <div className="setting-inline"><h4><Icon name="proxyService" />启用本地代理</h4>
          <Switch label="启用本地代理" checked={value.enabled} onChange={(enabled) => change({ ...value, enabled })} /></div>
        <p>启用后，模型列表和文本请求也会通过本机代理转发。生图始终需要配对本机后台。</p>
      </div>
    </section>
    <section className="setting-section">
      <SectionTitle description="启动链接会自动配对。若需要重新配对，在项目目录运行下方命令，复制终端显示的连接码。">连接配置</SectionTitle>
      <div className="setting-card setting-proxy-config">
        <div className="setting-inline setting-proxy-label"><span>启动命令</span><small><Icon name="terminal" />在终端运行</small></div>
        <div className="setting-command">
          <code>{proxyCommand}</code>
          <button className="setting-icon-button" type="button" aria-label={copied ? '已复制启动命令' : '复制启动命令'} onClick={() => void copyCommand()}>
            <Icon name={copied ? 'selected' : 'copy'} />
          </button>
        </div>
        <div className={value.enabled ? undefined : 'setting-inactive-field'}>
          <Field label="代理地址" note="需要与上方命令启动后，在终端打印的地址保持一致。">
            <input className="setting-input" disabled={!value.enabled} type="url" placeholder={defaultProxyAddress}
              value={value.address} onChange={(event) => change({ ...value, address: event.target.value })} />
          </Field>
        </div>
        <Field label="本机连接码" note="自动配对后可留空。仅供本机当前标签页使用，重启后台后失效，不会随设置导出。">
          <input className="setting-input" type="password" autoComplete="off" placeholder="需要重新配对时粘贴连接码"
            disabled={testing} value={code} onChange={event => setCode(event.currentTarget.value)} />
        </Field>
        <div className="setting-proxy-test">
          <button className="setting-button is-outline" type="button" disabled={testing} onClick={() => void checkConnection()}><Icon name="connection" />{testing ? '测试中…' : '测试连接'}</button>
          <p role="status" data-status={status?.kind}>{status?.message || (!value.enabled ? '可单独测试生图后台连接' : '')}</p>
        </div>
      </div>
      <p className="setting-note"><Icon name="info" />渠道中填写服务商的接口地址。关闭开关后，浏览器直接向渠道请求模型列表和文本。</p>
    </section>
  </>
}

export function WebDavSettings() {
  const [legacy, setLegacy] = useState(hasLegacyDavSettings)
  const [message, setMessage] = useState('')
  return <section className="setting-section">
    <SectionTitle description="当前版本仅在本机保存作品，不收集、导入或导出网盘账号和密码。">远程存储</SectionTitle>
    {legacy && <div className="setting-card setting-dav-config">
      <p>这个浏览器里有旧版 WebDAV 设置，可能包含明文密码。清除只影响这些设置，不会删除作品或渠道。</p>
      <button className="setting-button" type="button" onClick={() => {
        if (!window.confirm('清除本机旧版 WebDAV 地址、用户名和密码？清除后无法恢复。')) return
        try {
          localStorage.removeItem(davStorageKey)
          setLegacy(false)
          setMessage('已清除旧版 WebDAV 设置。')
        } catch { setMessage('清除失败，请检查浏览器站点存储权限。') }
      }}>清除旧版 WebDAV 设置</button>
    </div>}
    {message && <p className="setting-note" role="status">{message}</p>}
  </section>
}

function displayBytes(bytes?: number) {
  if (bytes === undefined) return { value: '—', unit: '' }
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024
    unit += 1
  }
  return { value: bytes.toLocaleString('zh-CN', { maximumFractionDigits: unit ? 1 : 0 }), unit: units[unit] }
}

export function LocalStorageSettings() {
  const [expanded, setExpanded] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState<Awaited<ReturnType<typeof readWorkspaceStats>>>()

  useEffect(() => {
    let mounted = true
    void readWorkspaceStats().then(
      (data) => { if (mounted) { setStats(data); setLoading(false) } },
      () => { if (mounted) { setStats(undefined); setLoading(false) } },
    )
    return () => { mounted = false }
  }, [refresh])

  const total = displayBytes(stats && stats.workspaceBytes + stats.imageBytes)
  const usage = displayBytes(stats?.usage)
  const quota = displayBytes(stats?.quota)
  const percentage = stats?.quota && stats.usage !== undefined ? Math.min(100, 100 * stats.usage / stats.quota) : undefined
  const overview: { label: string; size: ReturnType<typeof displayBytes>; note: string; icon: IconName }[] = [
    { label: '工作区数据', size: total, note: '按工作区内容和图片文件估算', icon: 'storageDb' },
    { label: '站点总占用', size: usage, note: '由浏览器报告', icon: 'drive' },
    { label: '站点配额', size: quota, note: '由浏览器动态分配', icon: 'layers' },
  ]
  const stores: { label: string; key: string; count?: number; bytes?: number; icon: IconName }[] = [
    { label: '工作区状态', key: workspaceStore, count: stats?.workspaceCount, bytes: stats?.workspaceBytes, icon: 'storageState' },
    { label: '图片文件', key: workspaceImagesStore, count: stats?.imageCount, bytes: stats?.imageBytes, icon: 'storageImage' },
  ]
  const status = loading ? '正在读取存储统计…' : !stats ? '读取存储统计失败。'
    : stats.savedAt === undefined ? '首次编辑后会创建本地存档。'
      : '最近保存于 ' + new Date(stats.savedAt).toLocaleString('zh-CN', { hour12: false })

  return <>
    <section className="setting-section">
      <SectionTitle action={<button type="button" className="setting-button is-outline" disabled={loading} onClick={() => {
        setLoading(true)
        setRefresh((value) => value + 1)
      }}><Icon name="refresh" />刷新统计</button>}>存储概览 <Badge bordered>本机</Badge></SectionTitle>
      <div className="setting-card setting-storage-summary">
        <div className="setting-stat-grid">
          {overview.map(({ label, size, note, icon }) => <div key={label} className="setting-stat">
            <p><Icon name={icon} />{label}</p><div><strong>{size.value}</strong><span>{size.unit}</span></div><small>{note}</small>
          </div>)}
        </div>
        {percentage !== undefined && <div className="setting-quota">
          <div className="setting-inline"><span>站点配额使用率</span><span><b>{percentage.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</b> %</span></div>
          <div className="setting-progress" role="progressbar" aria-label="站点配额使用率" aria-valuenow={percentage} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: percentage + '%' }} />
          </div>
          <div className="setting-inline"><span>已用 {usage.value} {usage.unit}</span><span>配额 {quota.value} {quota.unit}</span></div>
        </div>}
      </div>
      <p className="setting-time" role="status"><Icon name="clock" />{status}</p>
    </section>
    <section className="setting-section">
      <SectionTitle action={<small className="setting-muted">{stores.length} 个对象仓库{stats && '　·　' + (stats.imageCount + stats.workspaceCount) + ' 条记录'}</small>}>数据库明细 <Badge>1</Badge></SectionTitle>
      <div className="setting-card setting-database">
        <button type="button" className="setting-database-trigger" aria-expanded={expanded} aria-controls="setting-database-detail" onClick={() => setExpanded(!expanded)}>
          <span className="setting-card-icon"><Icon name="storageMain" /></span><span><strong>Infinite Canvas 主数据</strong><small>{workspaceDatabaseName}　<Badge bordered>V{workspaceDatabaseVersion}</Badge></small></span>
          <span className="setting-db-total">{total.value} <small>{total.unit}</small></span><span className={expanded ? 'setting-db-arrow' : 'setting-db-arrow is-collapsed'}><Icon name="storageArrow" /></span>
        </button>
        <div id="setting-database-detail" hidden={!expanded}>
          <table className="setting-data-table">
            <thead><tr><th>对象仓库</th><th>记录数</th><th>内容体积</th></tr></thead>
            <tbody>{stores.map((store) => {
              const size = displayBytes(store.bytes)
              return <tr key={store.key}>
                <td><span className="setting-card-icon"><Icon name={store.icon} /></span><span>{store.label}<small>{store.key}</small></span></td>
                <td>{store.count ?? '—'} <small>条</small></td><td>{size.value} <small>{size.unit}</small></td>
              </tr>
            })}</tbody>
          </table>
          <p className="setting-note"><Icon name="storageInfo" />内容体积按仓库数据估算，可能与浏览器报告的站点总占用不同。</p>
        </div>
      </div>
      <p className="setting-note"><Icon name="storageShield" />工作区保存在当前浏览器和站点地址下。</p>
    </section>
  </>
}
