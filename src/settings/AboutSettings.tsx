import { useEffect, useRef, useState } from 'react'
import { version } from '../../package.json'
import authorWechatQr from '../assets/author-wechat-qr.png'
import { Badge, Close, Icon, Modal, SectionTitle } from './controls'

const developer = '杨腾达（Yang Tengda）'
const wechatContacts = [
  { id: 'developer', name: developer, role: '开发者', qr: authorWechatQr, qrAlt: `${developer}的微信二维码` },
  { id: 'motion-designer', name: '呀土豆（Ya Potato）', role: '动效设计', qr: authorWechatQr, qrAlt: '暂用杨腾达的微信二维码' },
] as const
type WechatContact = typeof wechatContacts[number]['id']

const releaseNotes = [
  { version: '0.1.0', date: '2026-12-08', description: '无限画布上线' },
  { version: '0.0.9', date: '2026-12-07', description: '优化配置导入和导出提示，让配置文件的用途更清楚。' },
]

export function AboutSettings() {
  const [activeWechatContact, setActiveWechatContact] = useState<WechatContact | null>(null)
  const hoverTimeout = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(hoverTimeout.current), [])

  function selectWechatContact(contact: WechatContact | null) {
    window.clearTimeout(hoverTimeout.current)
    setActiveWechatContact(contact)
  }

  function previewWechatContact(contact: WechatContact) {
    if (contact === 'developer') {
      selectWechatContact(contact)
      return
    }

    window.clearTimeout(hoverTimeout.current)
    hoverTimeout.current = window.setTimeout(() => selectWechatContact(contact), 70)
  }

  return <>
    <section className="setting-section">
      <SectionTitle><Icon name="aboutInfo" />程序信息</SectionTitle>
      <dl className="setting-card setting-about-card">
        <div className="setting-about-row"><dt>程序名称</dt><dd><strong>无限画布</strong></dd></div>
        <div className="setting-about-row"><dt>当前版本</dt><dd>v{version}</dd></div>
      </dl>
    </section>
    <section className="setting-section">
      <SectionTitle><Icon name="author" />作者</SectionTitle>
      <dl className="setting-card setting-about-card">
        <div className="setting-about-row">
          <dt>开发者</dt>
          <dd className="setting-about-author">
            <button type="button" className="setting-icon-button setting-about-contact" aria-haspopup="dialog"
              aria-label="联系作者：微信二维码" title="联系作者：微信二维码" onClick={() => selectWechatContact('developer')}>
              <Icon name="wechat" />
            </button>
            <span>{developer}</span>
          </dd>
        </div>
      </dl>
    </section>
    <section className="setting-section">
      <SectionTitle><Icon name="history" />更新日志</SectionTitle>
      <ul className="setting-card setting-about-card setting-about-releases">
        {releaseNotes.map(({ version, date, description }) => <li className="setting-about-release" key={version}>
          <div className="setting-inline"><strong>v{version}</strong><time dateTime={date}>{date.replaceAll('-', '.')}</time></div>
          <p>{description}</p>
        </li>)}
      </ul>
    </section>
    {activeWechatContact && <Modal id="setting-author-wechat" open className="setting-card-dialog" onClose={() => selectWechatContact(null)}>
      <header className="setting-card-dialog-header">
        <h2 id="setting-author-wechat-title">微信联系作者</h2>
        <Close onClose={() => selectWechatContact(null)} label="关闭作者微信" />
      </header>
      <div className="setting-wechat-contacts">
        {wechatContacts.map(({ id, name, role, qr, qrAlt }) => {
          const active = activeWechatContact === id
          const panelId = `setting-wechat-qr-${id}`
          return <div key={id}>
            <div id={panelId} className="setting-wechat-qr-panel" data-expanded={active ? '' : undefined} aria-hidden={!active}>
              <div className="setting-wechat-qr-content">
                <div className="setting-wechat-qr-frame"><img className="setting-about-qr" src={qr} alt={qrAlt} /></div>
              </div>
            </div>
            <button type="button" className="setting-card setting-dialog-info-card setting-about-contact-author"
              aria-expanded={active} aria-controls={panelId}
              onPointerEnter={(event) => { if (event.pointerType === 'mouse') previewWechatContact(id) }}
              onPointerLeave={(event) => {
                if (event.pointerType === 'mouse' && id === 'motion-designer') selectWechatContact('developer')
              }}
              onClick={() => selectWechatContact(id)}>
              <Icon name="author" /><span className="setting-dialog-info-text">{name}</span><Badge>{role}</Badge>
            </button>
          </div>
        })}
      </div>
    </Modal>}
  </>
}
