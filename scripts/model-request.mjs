import { isIP } from 'node:net'
import { Agent } from 'undici'
import { publicAddress, publicLookup } from './image-download.mjs'

// Reuse the image downloader's address checks at socket creation. A separate
// dispatcher keeps explicitly trusted model connections out of the public pool.
const publicModels = new Agent({
  connect: { lookup: (host, options, callback) => publicLookup(host, options, callback, AbortSignal.timeout(10000)) },
})
const trustedModels = new Agent()

function trusted(url) {
  return (process.env.CANVAS_TRUSTED_MODEL_ORIGINS || '').split(',').some(entry => entry.trim() === url.origin)
}

export function modelDestination(url) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return false
  if (trusted(url)) return true
  const host = url.hostname.replace(/^\[|\]$/g, '')
  return isIP(host) ? publicAddress(host) : !/(^|\.)localhost\.?$/i.test(host)
}

export async function modelFetch(address, options) {
  const url = new URL(address)
  if (!modelDestination(url)) throw new Error('本机或内网模型地址未获许可。')
  return fetch(url.href, { ...options, redirect: 'error', dispatcher: trusted(url) ? trustedModels : publicModels })
}
