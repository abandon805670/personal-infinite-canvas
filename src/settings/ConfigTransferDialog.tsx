import { useState } from 'react'
import { Badge, Close, Icon, Modal } from './controls'
import { configExportFilename } from './configTransfer'

export function ConfigTransferDialog({ title, description, importing, hasCredentials, onClose, onConfirm }: {
  title: string
  description: string
  importing: boolean
  hasCredentials: boolean
  onClose: () => void
  onConfirm: (includeCredentials: boolean) => void | Promise<void>
}) {
  const [includeCredentials, setIncludeCredentials] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function confirm() {
    setBusy(true)
    setError('')
    try {
      await onConfirm(includeCredentials)
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : '配置操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return <Modal id="setting-config-transfer" open className={importing ? 'setting-compact-dialog' : 'setting-card-dialog setting-export-dialog'}
    onClose={() => { if (!busy) onClose() }}>
    <header className={importing ? 'setting-subheader' : 'setting-card-dialog-header'}>
      <div><h2 id="setting-config-transfer-title">{title}</h2>{importing && <p>{description}</p>}</div>
      {!busy && <Close onClose={onClose} label="关闭配置窗口" />}
    </header>
    <div className={importing ? 'setting-scroll setting-config-body' : 'setting-export-body'}>
      {!importing && <>
        <p>{description}</p>
        <div className="setting-card setting-dialog-info-card">
          <Icon name="configFile" /><span className="setting-dialog-info-text">{configExportFilename}</span><Badge>JSON</Badge>
        </div>
      </>}
      {(!importing || hasCredentials) ? <label className="setting-config-choice">
        <input type="checkbox" checked={includeCredentials} disabled={busy}
          onChange={(event) => setIncludeCredentials(event.currentTarget.checked)} />
        <span>{importing ? '使用文件中的 API Key' : '包含 API Key'}
          {(importing || includeCredentials) && <small>{importing ? '跳过凭据时，相同连接的本机凭据会保留。' : 'API Key 会直接写入文件，请勿分享或上传。'}</small>}
        </span>
      </label> : <p>文件中没有凭据。相同连接的本机凭据会保留。</p>}
      {error && <p className="setting-config-error" role="alert">{error}</p>}
    </div>
    <footer className="setting-subfooter">
      <button className={importing ? 'setting-button' : 'setting-button is-outline'} type="button" disabled={busy} onClick={onClose}>取消</button>
      <button className="setting-button is-primary" type="button" disabled={busy} onClick={() => void confirm()}>
        {importing ? busy ? '正在导入…' : '确认导入' : <><Icon name="download" />导出 JSON</>}
      </button>
    </footer>
  </Modal>
}
