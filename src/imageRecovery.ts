import { promptHubsModelId } from '../scripts/prompt-hubs-models.mjs'
import { prepareImageTask, taskHeaders } from './imageGeneration'
import type { TaskState } from './imageGeneration'
import type { RequestCall, RequestEntry } from './requestLogStore'
import type { ImageBatchSettings, ImageNode, TextGenerationDraft } from './projects'
import { canvasRequest, proxyOrigin } from './serviceRequests'
import { channelEndpoint } from './settings/channelRequests'
import { channelModelRequest, preferredChannelModel } from './settings/imageModels'
import type { ImageModelOption } from './settings/imageModels'
import { identifyImageBlob } from '../scripts/image-mime.mjs'

type PendingTask = NonNullable<ImageNode['pendingTask']>

export function loggedOriginals(entry: RequestEntry) {
  if (entry.kind === '文本生成' || !['partial', 'failed'].includes(entry.status)) return []
  return entry.calls?.flatMap(call => {
    const { remoteId, received } = call
    if (!remoteId || !/^task_[\w-]{1,186}$/.test(remoteId) || call.remoteStatus !== 'completed' ||
        !received || !Number.isInteger(received) || received < 1 || received > 16) return []
    return Array.from({ length: received }, (_, index) => ({ remoteId, index }))
  }) ?? []
}

// Old logs contain a channel name and normalized model ID, never an API key or image URL.
export async function fetchLoggedOriginal(entry: RequestEntry, position: number, models: readonly ImageModelOption[]) {
  const target = loggedOriginals(entry)[position]
  if (!target) throw new Error('没有可查询的原任务。')
  const matches = new Map<string, ReturnType<typeof channelModelRequest>>()
  for (const model of models) {
    if (model.channelName !== entry.channel) continue
    try {
      const config = channelModelRequest(model, '生图')
      const id = promptHubsModelId(channelEndpoint(config.channel).url, model.id)
      if (id && id === entry.modelId) matches.set(model.channelId, config)
    } catch { /* An incomplete channel cannot be used for recovery. */ }
  }
  const [config] = matches.values()
  if (matches.size !== 1 || !config?.channel.key.trim()) throw new Error('请确认原卡藏渠道和模型已启用，且渠道名称没有重复。')
  const { proxy, channel } = config
  const origins = new Set([...(proxy.enabled ? [proxyOrigin(proxy.address)] : []), window.location.origin])
  const options = { redirect: 'error', cache: 'no-store', credentials: 'omit', headers: taskHeaders } as const
  for (const origin of origins) {
    let endpoint: string
    try {
      endpoint = proxyOrigin(origin) + '/api/image-tasks'
      const probe = await canvasRequest(endpoint, { ...options, signal: AbortSignal.timeout(4000) })
      const service = probe.ok && await probe.json()
      if (!service.sessionRequired || !service.imageTasks || !service.publicImageDownloads || !service.promptHubsRedownload) continue
    } catch { continue }
    const response = await canvasRequest(endpoint + '/redownload', {
      ...options, method: 'POST', signal: AbortSignal.timeout(65000),
      headers: { ...taskHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...target, key: channel.key.trim() }),
    }).catch(() => { throw new Error('取回原图超时或连接中断，请稍后重试。') })
    if (!response.ok) {
      const result = await response.json().catch(() => null)
      throw new Error(result?.error || '原图暂时无法取回。')
    }
    const blob = await identifyImageBlob(await response.blob())
    if (!blob) throw new Error('取回的文件不是有效图片。')
    return blob
  }
  throw new Error('请检查本机生图后台是否已经更新并启动。')
}

// Replay only the inputs captured at submit time, even if the user has since edited
// the prompt or rearranged the upstream cards.
export function originalInputs(settings: ImageBatchSettings): TextGenerationDraft {
  const order = new Map(settings.referenceOrder?.map((key, index) => [key, index]))
  const refs = [
    ...settings.upstreamReferences.map(ref => ({ key: 'upstream:' + ref.id, ref })),
    ...settings.references.map(ref => ({ key: 'uploaded:' + ref.id, ref })),
  ].sort((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size))
  const text = refs.flatMap(({ ref }) => 'text' in ref && ref.text ? [ref.text.trim()] : [])
  return {
    prompt: [settings.prompt.trim(), ...text].filter(Boolean).join('\n\n'),
    references: refs.flatMap(({ ref: { id, name, source } }) => source ? [{ id, name, source }] : []),
  }
}

function originalChannel(task: PendingTask, state: TaskState) {
  const { modelChannelId, model } = task.settings
  const option = preferredChannelModel('生图', JSON.stringify([modelChannelId, model]))
  if (!option) throw new Error('请在渠道设置中启用原来的生图模型。')
  const { channel, proxy } = channelModelRequest(option, '生图')
  const origin = proxyOrigin(new URL(task.endpoint).origin)
  if ((origin !== window.location.origin && (!proxy.enabled || origin !== proxyOrigin(proxy.address))) ||
      task.endpoint !== origin + '/api/image-tasks' || !/^[a-f0-9-]{36}$/.test(task.id)) {
    throw new Error('请恢复原来的本机任务服务设置。')
  }
  const id = promptHubsModelId(channelEndpoint(channel).url, model)
  if (!id || id !== task.asyncModel || id !== state.plan?.model) throw new Error('请恢复原来的卡藏渠道和模型。')
  const key = channel.key.trim()
  if (!key) throw new Error('请在原渠道填写 API Key。')
  return { option, key, id }
}

async function post(task: PendingTask, action: 'recover' | 'continue', data: object, signal: AbortSignal) {
  const response = await canvasRequest(task.endpoint + '/' + task.id + '/' + action, {
    method: 'POST', redirect: 'error', credentials: 'omit', headers: { ...taskHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  if (response.status === 409) throw new Error('原任务或参数已变化，请检查渠道设置。')
  if (!response.ok) throw new Error('本机任务服务暂时无法恢复任务。')
}

export function currentChannelKey(task: PendingTask) {
  const { modelChannelId, model } = task.settings
  const option = preferredChannelModel('生图', JSON.stringify([modelChannelId, model]))
  if (!option) return ''
  try { return channelModelRequest(option, '生图').channel.key.trim() } catch { return '' }
}

export async function credentialFingerprint(taskId: string, key: string) {
  const data = new TextEncoder().encode(taskId + '\0' + key)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 16)
}

export async function shouldAutoRecoverCredentials(taskId: string, calls: readonly RequestCall[] | undefined, currentKey: string) {
  const failed = calls?.filter(call => call.reconnecting && (call.http === 401 || call.http === 403)) ?? []
  if (!failed.length) return true
  if (!currentKey) return false
  const fingerprint = await credentialFingerprint(taskId, currentKey)
  return !failed.some(call => call.authFailedFingerprint === fingerprint)
}

export function recoverImageTask(task: PendingTask, state: TaskState, signal: AbortSignal) {
  const { key, id } = originalChannel(task, state)
  return post(task, 'recover', { key, model: id }, signal)
}

// Invoked by the explicit “继续生成” action only. The server also checks the
// original request fingerprint and remaining count before scheduling any new calls.
export async function continueImageTask(task: PendingTask, state: TaskState, signal: AbortSignal) {
  if (state.status !== 'paused' || !state.remaining || !state.plan) throw new Error('任务没有待提交的图片。')
  const { option } = originalChannel(task, state)
  const draft = { ...task.settings, ...originalInputs(task.settings) }
  const { spec } = await prepareImageTask(option, draft, signal, state.plan.referenceLimit, task.id)
  if (!spec.promptHubsAsync) throw new Error('原渠道已变化，无法继续。')
  await post(task, 'continue', { ...spec, confirmRemaining: state.remaining }, signal)
}
