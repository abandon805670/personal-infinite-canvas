// Never keep a raw response, request headers, image URLs or an exception stack in a task.
export function logText(value, secret = '') {
  if (typeof value !== 'string') return ''
  const text = secret ? value.replaceAll(secret, '[已隐藏]') : value
  return text
    .replace(/data:image\/[^\s"']+/gi, '[图片已省略]')
    .replace(/https?:\/\/[^\s"']+/gi, '[链接已省略]')
    .replace(/(?:bearer\s+|(?:authorization|api[_-]?key|x-goog-api-key|access_token|password)["']?\s*[:=]\s*["']?(?:bearer\s+)?)[^\s"',}]+/gi, '[已隐藏]')
    .replace(/\b(?:sk-[\w-]{6,}|AIza[\w-]{20,})/g, '[已隐藏]')
    .replace(/[A-Za-z0-9+/=_-]{128,}/g, '[数据已省略]')
}

export function channelError(body, secret) {
  const error = body?.error ?? body
  const code = error?.code ?? error?.status ?? error?.type
  const message = typeof error === 'string' ? error : error?.message
  return [typeof code === 'string' || typeof code === 'number' ? String(code) : '', message]
    .map(value => logText(value, secret).slice(0, 500)).filter(Boolean).join(' · ')
}

export function networkCode(error) {
  if (error?.name === 'TimeoutError') return 'TIMEOUT'
  const code = error?.cause?.code ?? error?.cause?.errors?.[0]?.code
  return typeof code === 'string' && /^[A-Z0-9_]{2,64}$/.test(code) ? code : ''
}
