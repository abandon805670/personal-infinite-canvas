import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Badge, Close, Icon, Modal } from './controls'
import type { IconName } from './icons'
import { Preferences } from './Preferences'
import { defaultPreferences } from './preferencesData'
import type { PreferencesState } from './preferencesData'
import { Channels } from './Channels'
import { AboutSettings } from './AboutSettings'
import { RequestLogs } from './RequestLogs'
import { LocalStorageSettings, ProxySettings, WebDavSettings } from './Connections'
import { proxyStorageKey, readProxySettings, saveProxySettings } from '../serviceRequests'
import type { ProxyState } from '../serviceRequests'
import type { Channel } from './channelData'
import { channelStorageKey, readChannels, saveChannelChange } from './channelStorage'
import type { ChannelChange } from './channelStorage'
import { ConfigTransferDialog } from './ConfigTransferDialog'
import { configExportFilename, hasCredentials, importConfig, parseConfig, serializeConfig } from './configTransfer'
import { downloadBlob } from '../downloadBlob'
import { publishChannelModels } from './imageModels'
import { px, useUtilityHints } from '../ui'
import './settings.css'
import './requestLogs.css'

const pages = {
  preferences: { title: '偏好设置', description: '更改会自动保存到当前浏览器。', icon: 'pref', activeIcon: 'prefActive' },
  channels: { title: '渠道', description: '渠道和 API Key 保存在当前浏览器。', icon: 'channel', activeIcon: 'channelActive' },
  proxy: { title: '本地代理', description: '通过本机代理转发请求，解决浏览器跨域限制。代理设置保存在当前浏览器。', icon: 'proxy', activeIcon: 'proxyActive' },
  logs: { title: '请求日志', description: '查看所有画布的生成请求、返回结果和失败原因。', icon: 'history', activeIcon: 'history' },
  dav: { title: 'WebDAV', description: '网盘同步尚未开放。', icon: 'dav', activeIcon: 'davActive' },
  storage: { title: '本地存储', description: '查看当前浏览器的存储占用和数据明细（只读）。', icon: 'storage', activeIcon: 'storageActive' },
  about: { title: '关于画布', description: '查看程序信息、作者与版本更新记录。', icon: 'info', activeIcon: 'info' },
} satisfies Record<string, { title: string; description: string; icon: IconName; activeIcon: IconName }>

type Page = keyof typeof pages
type ConfigDialog = { kind: 'export' } | { kind: 'import'; name: string; config: ReturnType<typeof parseConfig> }

const navigation: { title: string; items: Page[] }[] = [
  { title: '工作空间', items: ['preferences'] },
  { title: '模型与连接', items: ['channels', 'proxy', 'logs'] },
  { title: '同步与数据', items: ['dav', 'storage'] },
  { title: '应用信息', items: ['about'] },
]

function placeNavHighlight(nav: HTMLElement, button: HTMLElement) {
  const target = button.getBoundingClientRect()
  const bounds = nav.getBoundingClientRect()
  nav.style.setProperty('--settings-nav-x', px(target.left - bounds.left + nav.scrollLeft))
  nav.style.setProperty('--settings-nav-y', px(target.top - bounds.top + nav.scrollTop))
  nav.style.setProperty('--settings-nav-width', px(target.width))
  nav.style.setProperty('--settings-nav-height', px(target.height))
}

function loadChannelSettings(): { channels: Channel[]; error?: string } {
  try {
    return { channels: readChannels() }
  } catch (error) {
    return { channels: [], error: error instanceof Error ? error.message : '读取渠道失败。' }
  }
}

export function Settings({ open, onClose, preferences, onPreferences, onImportPreferences }: {
  open: boolean; onClose: () => void; preferences: PreferencesState; onPreferences: (value: PreferencesState) => void
  onImportPreferences: (value: PreferencesState) => Promise<void>
}) {
  const [page, setPage] = useState<Page>('preferences')
  const [channelSettings, setChannelSettings] = useState(loadChannelSettings)
  const { channels } = channelSettings
  const [proxy, setProxy] = useState(readProxySettings)
  const [notice, setNotice] = useState('')
  const [configDialog, setConfigDialog] = useState<ConfigDialog | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const nav = useRef<HTMLElement>(null)
  const highlighted = useRef<HTMLElement>(null)
  const configFile = useRef<HTMLInputElement>(null)
  const fileSelection = useRef(0)
  const current = pages[page]
  const hints = useUtilityHints('button', (group, button) => {
    highlighted.current = button
    placeNavHighlight(group, button)
  })

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [page, open])

  useLayoutEffect(() => {
    const group = nav.current
    if (!open || !group) return
    const observer = new ResizeObserver(() => {
      if (highlighted.current) placeNavHighlight(group, highlighted.current)
    })
    observer.observe(group)
    return () => {
      observer.disconnect()
      highlighted.current = null
      group.classList.remove('is-sliding', 'is-hint-visible')
    }
  }, [open])

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(''), 4500)
    return () => window.clearTimeout(timeout)
  }, [notice])

  useEffect(() => {
    publishChannelModels(channels, proxy)
  }, [proxy, channels])

  useEffect(() => {
    function syncSettings(event: StorageEvent) {
      if (event.storageArea !== localStorage) return
      if (event.key === channelStorageKey || event.key === null) setChannelSettings(loadChannelSettings())
      if (event.key === proxyStorageKey || event.key === null) setProxy(readProxySettings())
    }
    window.addEventListener('storage', syncSettings)
    return () => window.removeEventListener('storage', syncSettings)
  }, [])

  function changeChannels(change: ChannelChange) {
    try {
      setChannelSettings({ channels: saveChannelChange(change) })
    } catch (error) {
      return error instanceof Error ? error.message : '保存渠道失败。'
    }
  }

  function close() {
    fileSelection.current++
    setConfigDialog(null)
    setPage('preferences')
    setNotice('')
    onClose()
  }

  function changeProxy(value: ProxyState) {
    saveProxySettings(value)
    setProxy(value)
  }

  async function readConfigFile(file: File) {
    const selection = ++fileSelection.current
    try {
      const config = parseConfig(await file.text())
      if (selection === fileSelection.current) setConfigDialog({ kind: 'import', name: file.name, config })
    } catch (error) {
      if (selection === fileSelection.current) setNotice(error instanceof Error ? error.message : '无法读取配置文件。')
    }
  }

  function exportConfig(includeCredentials: boolean) {
    const contents = serializeConfig({ preferences, channels: readChannels(), proxy: readProxySettings() }, includeCredentials)
    downloadBlob(new Blob([contents], { type: 'application/json' }), configExportFilename)
    setNotice('已下载配置文件。')
  }

  async function applyConfig(config: ReturnType<typeof parseConfig>, includeCredentials: boolean) {
    try {
      await importConfig(config, includeCredentials, onImportPreferences)
      setNotice('配置已导入。')
    } finally {
      setChannelSettings(loadChannelSettings())
      setProxy(readProxySettings())
    }
  }

  return <Modal id="workspace-settings" className="settings-panel" open={open} onClose={close}>
    <div className="settings-layout" data-settings-page={page}>
      <aside className="settings-sidebar">
        <div className="settings-sidebar-heading"><strong>设置</strong></div>
        <nav ref={nav} aria-label="设置导航" className="settings-nav" {...hints}>
          <span className="settings-nav-highlight" aria-hidden="true" />
          {navigation.map((group) => <div className="settings-nav-group" key={group.title}>
            <p>{group.title}</p>
            {group.items.map((id) => <button type="button" aria-current={page === id ? 'page' : undefined} key={id}
              onClick={() => setPage(id)}><Icon name={page === id ? pages[id].activeIcon : pages[id].icon} /><span>{pages[id].title}</span></button>)}
          </div>)}
        </nav>
        <div className="settings-config">
          <div className="setting-inline"><span>配置管理</span><Badge bordered>JSON</Badge></div>
          <div className="settings-config-actions">
            <button type="button" className="setting-button is-outline" onClick={() => configFile.current?.click()}><Icon name="upload" />导入配置</button>
            <button type="button" className="setting-button is-outline" onClick={() => {
              fileSelection.current++
              setConfigDialog({ kind: 'export' })
            }}><Icon name="download" />导出配置</button>
          </div>
          <p className="setting-note"><Icon name="shield" /><span>默认导出不含 API Key。</span></p>
        </div>
      </aside>
      <div ref={scroll} className="setting-scroll settings-content">
        <header className="settings-header">
          <h2 id="workspace-settings-title">{current.title}</h2>
          <div className="settings-header-details">
            <p>{current.description}</p>
            {page === 'preferences' && <button type="button" className="setting-text-button"
              onClick={() => onPreferences(defaultPreferences())}>恢复默认设置</button>}
          </div>
        </header>
        {page === 'preferences' && <Preferences values={preferences} channels={channels} onChange={onPreferences} />}
        {page === 'channels' && <Channels channels={channels} onChange={changeChannels} proxy={proxy} loadError={channelSettings.error} />}
        {page === 'proxy' && <ProxySettings value={proxy} onChange={changeProxy} />}
        {page === 'logs' && <RequestLogs />}
        {page === 'dav' && <WebDavSettings />}
        {page === 'storage' && <LocalStorageSettings />}
        {page === 'about' && <AboutSettings />}
      </div>
      <Close onClose={close} />
      {notice && <p className="settings-notice" role="status">{notice}</p>}
    </div>
    <input ref={configFile} type="file" accept=".json,application/json" hidden onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) void readConfigFile(file)
    }} />
    {configDialog?.kind === 'export' && <ConfigTransferDialog title="导出配置"
      description="将当前配置保存为 JSON 文件，便于备份或迁移。"
      importing={false} hasCredentials={false} onClose={() => setConfigDialog(null)} onConfirm={exportConfig} />}
    {configDialog?.kind === 'import' && <ConfigTransferDialog title="导入配置"
      description={`将用「${configDialog.name}」中的配置替换偏好设置、渠道和本地代理设置。请只导入可信文件。旧版网盘配置和调用脚本将被忽略。`}
      importing hasCredentials={hasCredentials(configDialog.config)} onClose={() => setConfigDialog(null)}
      onConfirm={(includeCredentials) => applyConfig(configDialog.config, includeCredentials)} />}
  </Modal>
}
