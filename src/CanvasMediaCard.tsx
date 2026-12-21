import { artwork } from './artwork'
import type { ImageSize, MediaNode } from './projects'
import { useChannelModels } from './settings/imageModels'
import { videoResolutions } from './settings/preferencesData'
import { px } from './ui'
import './canvas-media-card.css'

const mediaCardSize: ImageSize = { width: 300, height: 140 }
const textCardSize: ImageSize = { width: 100, height: 100 }

export function mediaNodeDimensions(node: MediaNode): ImageSize {
  return node.capability === '文本' ? node.size ?? textCardSize : mediaCardSize
}

const icons = { 视频: artwork.addVideo, 文本: artwork.addText, 音频: artwork.addAudio }

export function CanvasMediaCard({ node, selected, boxed, highlighted, entering, dragging, inert, onSelect, onDelete, onUpdate }: {
  node: MediaNode; selected: boolean; boxed: boolean; highlighted: boolean; entering: boolean; dragging: boolean; inert: boolean
  onSelect: () => void; onDelete: () => void; onUpdate: (changes: Partial<MediaNode>) => void
}) {
  const { capability } = node
  const models = useChannelModels(capability)
  const model = node.modelKey ? models.find(({ key }) => key === node.modelKey) : models[0]
  return <article className={['canvas-media-node', selected && 'is-selected', entering && 'is-entering', dragging && 'is-dragging'].filter(Boolean).join(' ')}
    data-node-id={node.id} data-box-selected={boxed ? '' : undefined} data-box-highlight={highlighted ? '' : undefined}
    aria-label={`${capability}卡片`} inert={inert}
    style={{ left: px(node.x), top: px(node.y), width: px(mediaCardSize.width) }} onFocus={onSelect}>
    <div className="canvas-media-label">
      <img src={icons[capability]} alt="" width={12} height={12} />
      <span>{capability}</span>
      <button type="button" className="canvas-media-delete" aria-label={`删除${capability}卡片`} onClick={onDelete}>×</button>
    </div>
    <div className="canvas-media-configuration" style={{ height: px(mediaCardSize.height) }}>
      <textarea className="canvas-media-prompt" aria-label={`${capability}提示词`} placeholder="描述你想要生成的内容"
        value={node.prompt} onChange={(event) => onUpdate({ prompt: event.currentTarget.value })} />
      <div className="canvas-media-parameters">
        <label>
          <span>模型</span>
          <select aria-label={`${capability}模型`} value={model?.key ?? ''} disabled={!models.length}
            onChange={(event) => onUpdate({ modelKey: event.currentTarget.value })} title={model && `${model.name} · ${model.channelName}`}>
            {!model && <option value="" disabled>{models.length ? '选择模型' : '暂无可用模型'}</option>}
            {models.map(({ key, name, channelName }) => <option key={key} value={key}>{name} · {channelName}</option>)}
          </select>
        </label>
        {capability === '视频' && <label className="canvas-media-resolution">
          <span>分辨率</span>
          <select aria-label="视频分辨率" value={node.resolution ?? '720p'} onChange={(event) => onUpdate({ resolution: event.currentTarget.value })}>
            {videoResolutions.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>}
      </div>
    </div>
  </article>
}
