import { modelFetch } from './model-request.mjs'
import timers from 'node:timers/promises'
import { channelError, logText } from './request-diagnostics.mjs'
import { promptHubsEndpoint } from './prompt-hubs-models.mjs'

export { promptHubsEndpoint }
const pollInterval = 4000
const pending = new Set(['queued', 'submitted', 'processing'])
const transient = new Set([408, 429, 500, 502, 503, 504])
export const maxRecoveryAttempts = 20
export const maxPollTimeouts = 3
export const maxRecoveryWindow = 2 * 60 * 60_000

export function remainingRecoveryMs(call, now = Date.now()) {
  if (!call.startedAt) return maxRecoveryWindow
  return Math.max(0, maxRecoveryWindow - (now - call.startedAt))
}

export function recoveryExhausted(call, now = Date.now()) {
  return (call.recoveries ?? 0) >= maxRecoveryAttempts ||
    (call.timeouts ?? 0) >= maxPollTimeouts ||
    remainingRecoveryMs(call, now) <= 0
}

export function recoverablePoll(call, error, now = Date.now()) {
  if (!call.remoteId || call.remoteStatus === 'failed') return false
  if (recoveryExhausted(call, now)) return false
  return Boolean(call.reconnecting || error.name === 'TimeoutError' || transient.has(call.http) || [401, 403].includes(call.http))
}

function failure(json, key) {
  const reason = json?.error_message || json?.error_code
    ? { code: json.error_code, message: json.error_message }
    : json
  return channelError(reason, key) || '卡藏生图任务失败'
}

// Each paid generation has one stable key. Once accepted, only GET the original task.
export async function promptHubsImages(spec, idempotencyKey, call, signal, save) {
  const auth = { accept: 'application/json', authorization: 'Bearer ' + spec.key }
  const restoring = !!call.remoteId
  if (restoring && !/^[\w-]{1,191}$/.test(call.remoteId)) throw new Error('卡藏任务 ID 无效')
  const roundDeadline = ms => {
    const remaining = remainingRecoveryMs(call)
    if (remaining <= 0) throw new DOMException('卡藏任务等待超时，请核对渠道记录。', 'TimeoutError')
    return AbortSignal.timeout(Math.min(ms, remaining))
  }
  if (restoring && ((call.timeouts ?? 0) >= maxPollTimeouts || (call.recoveries ?? 0) > maxRecoveryAttempts)) {
    throw new DOMException('卡藏任务等待超时，请核对渠道记录。', 'TimeoutError')
  }
  const submit = restoring ? undefined : {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json', prefer: 'respond-async', 'idempotency-key': idempotencyKey },
    // The last batch can be smaller. Reuse this exact payload for every retry.
    body: JSON.stringify({ ...spec.body, n: call.requested ?? spec.body.n }),
  }
  let url = restoring ? new URL('/v1/tasks/' + call.remoteId, promptHubsEndpoint).href : promptHubsEndpoint
  let first = true
  let failures = 0
  // The documented 500 second execution window excludes queue time.
  let deadline = roundDeadline(30 * 60_000)
  let started = false
  while (true) {
    if (remainingRecoveryMs(call) <= 0) {
      call.timeouts = (call.timeouts ?? 0) + 1
      throw new DOMException('卡藏任务等待超时，请核对渠道记录。', 'TimeoutError')
    }
    const polling = !!call.remoteId
    const waiting = AbortSignal.any([signal, deadline])
    const retries = polling ? 12 : 2
    if (!first && (polling || failures)) {
      // Give an offline connection time to recover without repeatedly hitting the channel.
      const interval = failures > 2 ? Math.min(16_000, pollInterval * (failures - 1)) : pollInterval
      try { await timers.setTimeout(interval, undefined, { signal: waiting }) }
      catch (error) {
        if (deadline.aborted && !signal.aborted) call.timeouts = (call.timeouts ?? 0) + 1
        throw waiting.reason ?? error
      }
    }
    first = false
    if (deadline.aborted && !signal.aborted) call.timeouts = (call.timeouts ?? 0) + 1
    waiting.throwIfAborted()
    let response, json
    try {
      response = await modelFetch(url, {
        ...(polling ? { method: 'GET', headers: auth } : submit),
        redirect: 'error',
        signal: AbortSignal.any([waiting, AbortSignal.timeout(polling ? 20_000 : 60_000)]),
      })
      call.http = response.status
      json = await response.json().catch(error => {
        if (!response.ok && error instanceof SyntaxError) return null
        throw error
      })
    } catch (error) {
      if (deadline.aborted && !signal.aborted) call.timeouts = (call.timeouts ?? 0) + 1
      waiting.throwIfAborted()
      if (!response) delete call.http
      if (++failures > retries) {
        if (error instanceof SyntaxError) {
          delete call.reconnecting
          throw new Error('卡藏未返回有效的任务信息')
        }
        throw error
      }
      call.reconnecting = true
      continue
    }
    delete call.reconnecting
    const id = json?.task_id || (response.ok && json?.id)
    if (!polling && typeof id === 'string' && /^[\w-]{1,191}$/.test(id) && logText(id, spec.key) === id) {
      call.remoteId = id
      url = new URL('/v1/tasks/' + id, promptHubsEndpoint).href
      delete submit.body
      // Commit the receipt before interpreting even a response containing an immediate result.
      await save()
    }
    if (json?.status === 'failed') {
      call.remoteStatus = 'failed'
      delete call.progress
      throw new Error(failure(json, spec.key))
    }
    if (!response.ok) {
      if (transient.has(response.status) && ++failures <= retries) {
        call.reconnecting = true
        continue
      }
      call.error = failure(json, spec.key)
      throw new Error('卡藏' + (polling ? '查询' : '提交') + '失败（HTTP ' + response.status + '）')
    }
    failures = 0
    if (json?.error || json?.error_code) throw new Error(failure(json, spec.key))
    const status = json?.status
    const data = json?.data ?? json?.result?.data
    if (status === 'completed' || (!status && Array.isArray(data) && data.length)) {
      if (!Array.isArray(data) || !data.length) throw new Error('卡藏任务已完成，但没有返回图片')
      call.remoteStatus = 'completed'
      delete call.progress
      return { data }
    }
    if (!call.remoteId) throw new Error('卡藏未返回有效的任务 ID，已停止提交')
    if (status && !pending.has(status)) throw new Error('卡藏返回了无法识别的任务状态')
    if (!status && response.status !== 202 && polling) throw new Error('卡藏未返回任务状态')
    call.remoteStatus = status || 'queued'
    if (!started && (status === 'submitted' || status === 'processing')) {
      started = true
      deadline = roundDeadline(10 * 60_000)
    }
    if (typeof json?.progress === 'string' && /^(?:100|\d{1,2})%$/.test(json.progress)) call.progress = json.progress
    else delete call.progress
    await save()
  }
}
