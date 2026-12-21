// Shared by the editor, configuration imports and the actual request path.
export function serviceAddress(value: string) {
  const address = value.trim()
  if (!/^https?:\/\/[^/\\\s]/i.test(address) || /[\s\\?#\u0000-\u001f\u007f]/.test(address) ||
      address.split('/')[2].includes('@') || !URL.canParse(address)) return
  const url = new URL(address)
  if (!url.hostname || url.username || url.password) return
  return url
}

export function validModelPrice(value: unknown) {
  return value === undefined || value === '' || (typeof value === 'string' &&
    /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)))
}
