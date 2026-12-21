import { Icon, SectionTitle, Segments, Select } from './controls'
import type { IconName } from './icons'
import type { Capability, Channel } from './channelData'
import { channelModelOptions, modelChoices } from './imageModels'
import { audioVoices, audioFormats, validAudioRate, imageCounts, imageResolutions, modelPreferenceKeys, referenceConcurrencyOptions, videoResolutions } from './preferencesData'
import type { PreferencesState } from './preferencesData'

const modelGroups = [
  { capability: '生图', title: '默认生图模型', icon: 'image' },
  { capability: '视频', title: '默认视频模型', icon: 'video' },
  { capability: '文本', title: '默认文本模型', icon: 'text' },
  { capability: '音频', title: '默认音频模型', icon: 'audio' },
] satisfies { capability: Capability; title: string; icon: IconName }[]

export function Preferences({ values, channels, onChange }: { values: PreferencesState; channels: readonly Channel[]; onChange: (value: PreferencesState) => void }) {
  const models = channelModelOptions(channels)
  function set<Key extends keyof PreferencesState>(key: Key, value: PreferencesState[Key]) {
    onChange({ ...values, [key]: value })
  }

  return <>
    <section className="setting-section">
      <SectionTitle description="为不同类型的创作，指定优先使用的模型。">默认模型</SectionTitle>
      <div className="setting-model-grid">
        {modelGroups.map(({ capability, title, icon }) => {
          const key = modelPreferenceKeys[capability]
          const choices = modelChoices(models.filter((model) => model.capability === capability))
          const value = choices.some((option) => option.value === values[key]) ? values[key] : ''
          return <div className="setting-card setting-model-card" key={key}>
            <h4><Icon name={icon} />{title}</h4>
            <Select label={title} value={choices.length ? value : ''} disabled={!choices.length}
              options={choices.length ? [{ value: '', label: '自动选择' }, ...choices] : []} placeholder="暂无可用模型"
              icon="unset" menuTitle onChange={(choice) => set(key, choice)} />
          </div>
        })}
      </div>
    </section>
    <section className="setting-section">
      <SectionTitle description="设置默认生成参数，单个节点仍可独立调整。">生成偏好</SectionTitle>
      <div className="setting-card setting-preference-card">
        <div className="setting-preference-row">
          <div><h4>画布默认生图张数</h4><p>新建画布生图和配置节点时默认使用。</p></div>
          <Segments label="画布默认生图张数" value={values.images} options={imageCounts} onChange={(value) => set('images', value)} />
        </div>
        <div className="setting-preference-row">
          <div><h4>图生图并发数</h4><p>使用参考图时，同时发送的请求数，其余请求将排队。</p></div>
          <Select label="图生图并发数" value={values.concurrency} options={referenceConcurrencyOptions} onChange={(value) => set('concurrency', value)} />
        </div>
        <div className="setting-preference-split">
          <div><p>默认生图分辨率</p><Select label="默认生图分辨率" value={values.imageSize} options={imageResolutions} onChange={(value) => set('imageSize', value)} /></div>
          <div><p>默认视频分辨率</p><Select label="默认视频分辨率" value={values.videoSize} options={videoResolutions} onChange={(value) => set('videoSize', value)} /></div>
        </div>
      </div>
    </section>
    <section className="setting-section">
      <SectionTitle>音频偏好</SectionTitle>
      <div className="setting-card setting-audio-grid">
        <div><p>默认音频声音</p><Select label="默认音频声音" value={values.voice} options={audioVoices} onChange={(value) => set('voice', value)} /></div>
        <div><p>默认音频格式</p><Select label="默认音频格式" value={values.audioFormat} options={audioFormats} onChange={(value) => set('audioFormat', value)} /></div>
        <label className="setting-field"><span>默认音频语速</span><span className="setting-input-suffix"><input className="setting-input" aria-label="默认音频语速" type="number" min="0.25" max="4" step="0.05" value={values.rate} onBlur={() => { if (!validAudioRate(values.rate)) set('rate', '1') }} onChange={(event) => set('rate', event.target.value)} /><span>×</span></span></label>
      </div>
    </section>
  </>
}
