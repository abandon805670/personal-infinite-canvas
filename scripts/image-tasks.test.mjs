import test from 'node:test'
import assert from 'node:assert/strict'
import { scheduleImages } from './image-tasks.mjs'

async function simulate(mode, target, maxBatch, replies) {
  const calls = []
  const saved = []
  const result = await scheduleImages({ mode, target, maxBatch }, async size => {
    const index = calls.push(size) - 1
    assert.ok(index < replies.length, 'unexpected extra upstream call')
    const reply = replies[index]
    if (reply instanceof Error) throw reply
    return { images: Array.from({ length: reply.count }, (_, i) => index + '-' + i), blocked: reply.blocked }
  }, async (items, slot) => { saved.push({ slot, items }) }, new AbortController().signal)
  return { calls, result, saved: saved.sort((a, b) => a.slot - b.slot).flatMap(s => s.items) }
}

test('variable output is capped and sequential, and overshoot is truncated', async () => {
  const run = await simulate('variable', 8, 1, Array(3).fill({ count: 3 }))
  assert.deepEqual(run.calls, [1, 1, 1])
  assert.equal(run.saved.length, 8)
  assert.equal(run.result.status, 'completed')
  assert.equal((await simulate('variable', 8, 1, Array(8).fill({ count: 1 }))).calls.length, 8)
})

test('unknown-size jobs stop on empty, blocked or failed response', async () => {
  for (const response of [{ count: 0 }, { count: 1, blocked: true }, new Error('mock failure')]) {
    const run = await simulate('variable', 8, 1, [{ count: 2 }, response])
    assert.equal(run.calls.length, 2)
    assert.equal(run.result.status, 'partial')
  }
  assert.equal((await simulate('variable', 8, 1, [{ count: 0 }])).result.status, 'failed')
})

test('layers make a single request and keep the whole group at any target', async () => {
  for (const target of [1, 8]) {
    const run = await simulate('layers', target, 1, [{ count: 5 }])
    assert.deepEqual(run.calls, [1])
    assert.equal(run.saved.length, 5)
    assert.equal(run.result.status, 'completed')
  }
})

test('zero delivered images fail with the upstream reason in every mode', async () => {
  for (const mode of ['fixed', 'variable', 'layers']) {
    for (const [reply, reason] of [
      [{ count: 0, blocked: true }, '渠道审核拦截'],
      [new Error('渠道响应超时'), '渠道响应超时'],
    ]) {
      const run = await simulate(mode, 8, 4, [reply, reply])
      assert.deepEqual(run.result, { status: 'failed', issue: reason })
      assert.equal(run.saved.length, 0)
    }
  }
})

test('known-size jobs reserve the remainder and never replace missing images', async () => {
  const run = await simulate('fixed', 6, 4, [{ count: 4 }, { count: 2 }])
  assert.deepEqual(run.calls, [4, 2])
  assert.equal(run.saved.length, 6)
  for (const response of [{ count: 1 }, new Error('mock'), { count: 0, blocked: true }]) {
    const partial = await simulate('fixed', 6, 4, [{ count: 4 }, response])
    assert.deepEqual(partial.calls, [4, 2])
    assert.equal(partial.result.status, 'partial')
    assert.equal(partial.saved.length, 4 + (response.count ?? 0))
  }
})

test('one-image calls limit concurrency and stop dispatch after a shortage', async () => {
  let active = 0
  let peak = 0
  let calls = 0
  const result = await scheduleImages({ mode: 'fixed', target: 8, maxBatch: 1 }, async size => {
    assert.equal(size, 1)
    const first = ++calls === 1
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, first ? 5 : 15))
    active--
    return { images: first ? [] : ['image'] }
  }, async () => {}, new AbortController().signal)
  assert.equal(peak, 2)
  assert.equal(calls, 2)
  assert.equal(result.status, 'partial')
})
