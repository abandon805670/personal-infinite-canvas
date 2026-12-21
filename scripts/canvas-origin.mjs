export const localHost = /^(localhost|127(?:\.\d+){3}|\[::1\])(?::\d+)?$/

export function canvasOrigin(origin) {
  if (!origin || !URL.canParse(origin)) return false
  const url = new URL(origin)
  if (origin !== url.origin || !['http:', 'https:'].includes(url.protocol) || !localHost.test(url.host)) return false
  return ['5173', '4173'].includes(url.port) ||
    (process.env.CANVAS_ALLOWED_ORIGINS || '').split(',').some(entry => entry.trim() === origin)
}
