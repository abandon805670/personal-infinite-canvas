import { serviceAddress } from './serviceAddress'

export const davStorageKey = 'infinite-canvas.webdav'

// Only validate legacy backups. Never restore, read or export a WebDAV password.
export function isDavConfig(value: unknown) {
  return !!value && typeof value === 'object' &&
    'address' in value && typeof value.address === 'string' &&
    (value.address === '' || !!serviceAddress(value.address)) &&
    'username' in value && typeof value.username === 'string' &&
    (!('password' in value) || typeof value.password === 'string')
}

export function hasLegacyDavSettings() {
  try { return localStorage.getItem(davStorageKey) !== null } catch { return false }
}
