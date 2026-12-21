import test from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { imageTransport, publicAddress, publicImageResponse, publicLookup } from './image-download.mjs'
import { canvasOrigin } from './canvas-origin.mjs'

test('only public addresses are eligible for image downloads', async () => {
  for (const ip of ['127.0.0.1', '0.0.0.0', '10.1.2.3', '172.20.1.2', '192.168.1.1', '100.64.1.1',
    '169.254.1.1', '198.18.7.69', '198.19.255.255', '224.0.0.1', '::', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2002::1', '2001:db8::1']) {
    assert.equal(publicAddress(ip), false, ip)
  }
  assert.ok(publicAddress('1.1.1.1'))
  assert.ok(publicAddress('2606:4700:4700::1111'))
  await new Promise(resolve => publicLookup('localhost', { all: true }, error => {
    assert.ok(error?.permanent)
    resolve()
  }))
})

test('a virtual DNS response never reaches the socket, including redirects and other public image hosts', async t => {
  const host = 'console.prompt-hubs.com'
  const cdnHost = 'cdn.images-host.com'
  const url = 'https://' + host + '/v1/images/content?token=test-only'
  const lookups = [], connections = []
  let system = ['198.18.7.8'], answer = ['1.1.1.1'], question, redirectTo = ''
  t.mock.method(dns, 'lookup', (name, opts, cb) => {
    cb(null, system.map(address => ({ address, family: 4 })))
  })
  t.mock.method(globalThis, 'fetch', async (address, opts) => {
    lookups.push(address.href)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers, undefined)
    const name = new URL(address).searchParams.get('name')
    return Response.json({ Status: 0, Question: [{ name: (question ?? name) + '.', type: 1 }],
      Answer: answer.map(data => ({ type: 1, data })) })
  })
  t.mock.method(https, 'get', (address, opts, receive) => {
    const request = new EventEmitter()
    queueMicrotask(() => opts.lookup(address.hostname, { all: true }, (error, records) => {
      if (error) return request.emit('error', error)
      connections.push({ host: address.hostname, records })
      if (redirectTo && address.hostname === host) {
        return receive(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: redirectTo } }))
      }
      receive(Object.assign(Readable.from([]), { statusCode: 200, headers: {} }))
    }))
    return request
  })
  const download = (address = url) => publicImageResponse(address, AbortSignal.timeout(2000))
  assert.equal((await download()).status, 200)
  assert.deepEqual(connections, [{ host, records: [{ address: '1.1.1.1', family: 4 }] }])
  assert.equal(new URL(lookups[0]).searchParams.get('name'), host)
  assert.doesNotMatch(lookups[0], /test-only|token|images|content/)
  // Redirect targets and other public paths/hosts also resolve via public DNS when Fake-IP is active.
  redirectTo = 'https://' + cdnHost + '/bucket/pic.png?sig=secret'
  assert.equal((await download()).status, 200)
  assert.equal(connections.at(-1).host, cdnHost)
  assert.equal(new URL(lookups.at(-1)).searchParams.get('name'), cdnHost)
  assert.doesNotMatch(lookups.at(-1), /bucket|pic|secret/)
  redirectTo = ''
  assert.equal((await download(url.replace('content', 'other'))).status, 200)
  // Reserved/internal hostnames and IP literals must still be rejected without calling public DNS.
  const lookupCountBeforeRejects = lookups.length
  for (const address of [url.replace(host, host + '.test'), url.replace(host, 'nas.local'),
    url.replace(host, 'internal'), url.replace(host, '198.18.7.8')]) {
    await assert.rejects(download(address), { permanent: true })
  }
  for (system of [['127.0.0.1'], ['192.168.0.1', '198.18.7.8'], ['1.1.1.1', '198.18.7.8']]) {
    await assert.rejects(download(), { permanent: true })
  }
  assert.equal(lookups.length, lookupCountBeforeRejects)
  system = ['198.19.0.12']
  for (answer of [[], ['198.18.7.8'], ['127.0.0.1'], ['1.1.1.1', '10.0.0.2'], ['::1']]) {
    await assert.rejects(download(), { permanent: true })
  }
  answer = ['1.1.1.1']
  question = 'other.test'
  await assert.rejects(download(), /解析/)
  question = undefined
  system = ['8.8.8.8']
  assert.equal((await download()).status, 200)
  assert.deepEqual(connections.at(-1), { host, records: [{ address: '8.8.8.8', family: 4 }] })
})

test('image redirects validate each new address and stop at the hop limit', async t => {
  const calls = []
  let location = '/next'
  t.mock.method(imageTransport, 'get', async url => {
    calls.push(url.href)
    return url.pathname === '/next' ? new Response('ok') : new Response('', { status: 302, headers: { location } })
  })
  const request = () => publicImageResponse('https://images.test/start', new AbortController().signal)
  assert.equal(await (await request()).text(), 'ok')
  assert.deepEqual(calls, ['https://images.test/start', 'https://images.test/next'])
  for (location of ['http://localhost/a', '//[::1]/a', 'http://192.168.1.1/a', 'file:///a', 'https://user@images.test']) {
    calls.length = 0
    await assert.rejects(request(), { permanent: true })
    assert.equal(calls.length, 1)
  }
  location = '/loop'
  await assert.rejects(request(), /跳转次数/)
})

test('local proxy limits browser origins to canvas frontends', () => {
  assert.equal(canvasOrigin('http://localhost:5173'), true)
  assert.equal(canvasOrigin('http://127.0.0.1:4173'), true)
  assert.equal(canvasOrigin('http://localhost:9999'), false)
  assert.equal(canvasOrigin('https://example.test:5173'), false)
})
