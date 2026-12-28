import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregate, context, project, settings } from '../extension/sync.mjs'

test('whitelist rejects URLs, content, identifiers, private profile names and success domains', () => {
  const device = context({ generation: '123', profile: 'personal', tag: 'custom-123456789abc' })
  assert.deepEqual(device, { state: 'on', profile: 'custom-123456789abc' })
  assert.equal(context({ generation: '', profile: 'V2DPI выключен' }).state, 'off')
  assert.equal(context().state, 'unknown')
  assert.equal(context({ generation: '1', tag: 'private' }).profile, 'unknown')
  assert.equal(project('network', 'ok', 'success.test', 123, 1).host, undefined)
  assert.equal(project('network', 'ERR_FAILED', 'https://bad.test/path', 123, 1).host, undefined)
  assert.equal(project('event', 'page text', null, 123, 1), undefined)
  assert.deepEqual(project('event', 'profile', null, 123, 1, device), {
    kind: 'event',
    time: 123,
    code: 'profile',
    count: 1,
    ...device,
  })
})
test('aggregation separates intervals and profile changes and preserves corrections', () => {
  const row = project('youtube', 'slow', 'cdn.test', 1, 1, { state: 'off' })
  const rows = aggregate([
    row,
    row,
    { ...row, time: 300001 },
    { ...row, state: 'unknown' },
    { ...row, count: -1 },
  ])
  assert.deepEqual(
    rows.map((r) => r.count),
    [2, 1, 1, -1],
  )
})
test('sync configuration forbids insecure remote origins and embedded credentials', () => {
  const base = { source: 'pc-cudy', token: 'a'.repeat(64) }
  for (const origin of [
    'http://example.org',
    'https://key@example.org',
    'https://example.org/x',
    'https://example.org?token=x',
  ]) {
    assert.throws(() => settings({ ...base, origin }))
  }
  assert.ok(settings({ ...base, origin: 'https://example.org' }))
})

test('keep per-network and per-profile YouTube denominators in a shared sync interval', () => {
  const row = {
    time: 1,
    kind: 'network',
    code: 'ok',
    count: 1,
    network: 'aaaaaaaaaaaaaaaa',
    variant: 'bbbbbbbbbbbbbbbb',
  }
  const video = { ...row, service: 'youtube' }
  assert.deepEqual(
    aggregate([
      row,
      video,
      video,
      { ...video, network: '1111111111111111' },
      { ...video, variant: '2222222222222222' },
    ]).map((r) => r.count),
    [1, 2, 1, 1],
  )
})
