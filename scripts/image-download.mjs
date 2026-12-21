import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'

const denied = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) denied.addSubnet(network, prefix)
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  denied.addSubnet(network, prefix, 'ipv6')
}

export function publicAddress(address) {
  const family = isIP(address)
  if (!family || address.includes('%') || (family === 6 && !globalV6.check(address, 'ipv6'))) return false
  if (denied.check(address, family === 6 ? 'ipv6' : 'ipv4')) return false
  const local = new BlockList()
  for (const entries of Object.values(networkInterfaces())) {
    for (const item of entries ?? []) local.addAddress(item.address, item.family === 'IPv6' ? 'ipv6' : 'ipv4')
  }
  return !local.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

function blocked(message = '图片下载地址不符合要求，请使用公网 HTTP 或 HTTPS 图片链接。') {
  return Object.assign(new Error(message), { permanent: true })
}

// Some system resolvers give every public site a 198.18/15 placeholder. Never
// connect to that range. Only query public DNS when a public domain name
// resolves exclusively to that virtual range, without sending paths or tokens.
const placeholder = new BlockList()
placeholder.addSubnet('198.18.0.0', 15)
const nonPublicSuffixes = new Set([
  'localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp',
  'arpa', 'test', 'example', 'invalid', 'localdomain', 'alt',
])

function publicHostname(host) {
  const name = host.replace(/\.$/, '').toLowerCase()
  if (!name || isIP(name)) return false
  const labels = name.split('.')
  if (labels.length < 2 || nonPublicSuffixes.has(labels.at(-1))) return false
  return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}

async function queryDoh(host, type, family, signal) {
  const url = new URL('https://dns.google/resolve')
  url.searchParams.set('name', host)
  url.searchParams.set('type', type)
  url.searchParams.set('edns_client_subnet', '0.0.0.0/0')
  const response = await fetch(url, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('图片域名暂时无法解析')
  }
  const result = await response.json()
  const expectedType = type === 'AAAA' ? 28 : 1
  if (result.Status === 3) {
    throw blocked('图片已生成，但无法确认图片服务器的公网地址。请检查网络代理的 DNS 设置。')
  }
  if (result.Status !== 0 || result.TC ||
      result.Question?.[0]?.name?.replace(/\.$/, '').toLowerCase() !== host.toLowerCase() ||
      result.Question[0].type !== expectedType) {
    throw new Error('图片域名暂时无法解析')
  }
  if (!Array.isArray(result.Answer)) return undefined
  return result.Answer.filter(item => item.type === expectedType).map(item => ({ address: item.data, family }))
}

async function providerRecords(host, signal) {
  const ipv4 = await queryDoh(host, 'A', 4, signal)
  if (ipv4) return ipv4
  const ipv6 = await queryDoh(host, 'AAAA', 6, signal)
  if (ipv6) return ipv6
  throw new Error('图片域名暂时无法解析')
}

// Return the actual validated addresses to the socket. No lookup after validation.
export function publicLookup(host, options, callback, dnsSignal) {
  dns.lookup(host, { all: true }, async (error, addresses) => {
    if (error) return callback(error)
    try {
      if (!addresses.length) throw blocked()
      const placeholdersOnly = addresses.every(item => item.family === 4 && placeholder.check(item.address))
      if (placeholdersOnly && dnsSignal && publicHostname(host)) {
        addresses = await providerRecords(host, dnsSignal)
        dnsSignal.throwIfAborted()
      }
      if (!addresses.length || !addresses.every(item => isIP(item.address) === item.family && publicAddress(item.address))) {
        throw blocked(placeholdersOnly
          ? '图片已生成，但无法确认图片服务器的公网地址。请检查网络代理的 DNS 设置。' : undefined)
      }
    } catch (failure) { return callback(failure) }
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  })
}

function requestImage(url, signal) {
  const client = url.protocol === 'https:' ? https : http
  const lookup = (host, options, callback) => publicLookup(host, options, callback, signal)
  return new Promise((resolve, reject) => {
    client.get(url, { agent: false, lookup, signal }, response => {
      const status = response.statusCode
      try {
        resolve({ status, ok: status >= 200 && status < 300, headers: new Headers(response.headers), body: Readable.toWeb(response) })
      } catch (error) {
        response.destroy()
        reject(error)
      }
    }).once('error', reject)
  })
}

export const imageTransport = { get: requestImage }

export async function publicImageResponse(address, signal) {
  let base
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted()
    if (!address || !URL.canParse(address, base)) throw blocked()
    const url = new URL(address, base)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        /(^|\.)localhost\.?$/i.test(host) || (isIP(host) && !publicAddress(host))) throw blocked()
    const response = await imageTransport.get(url, signal)
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    address = response.headers.get('location')
    base = url
  }
  throw blocked('图片下载跳转次数过多。')
}
