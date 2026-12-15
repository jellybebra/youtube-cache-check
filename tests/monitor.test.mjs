import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, empty, record, sample, suspects } from '../extension/monitor.mjs'

const host = 'rr1---sn-example.googlevideo.com'
const base = {
  url: 'https://' + host + '/videoplayback?id=secret',
  initiator: 'https://www.youtube.com', tabId: 1, type: 'xmlhttprequest',
  requestId: '1', method: 'GET', timeStamp: 10
}
function fixture() {
  return { ...empty(), journal: {} }
}
function send(state, stage, overrides = {}) {
  const event = sample(stage, { ...base, ...overrides })
  const episode = event && apply(state, event)
  if (episode) record(state.journal, episode)
}
function finish(state, ms, statusCode = 206, error) {
  send(state, 'start')
  send(state, 'response', { timeStamp: 10 + ms, statusCode })
  send(state, error ? 'error' : 'done', { timeStamp: 90000, statusCode, error })
}

test('only YouTube tab playback, no query or initiator retained', () => {
  for (const fields of [
    { tabId: -1 }, { type: 'script' }, { method: 'OPTIONS' },
    { initiator: undefined }, { initiator: 'null' }, { initiator: 'https://notyoutube.com' },
    { initiator: 'https://youtube.com.example.org' },
    { url: 'https://fakegooglevideo.com/videoplayback' },
    { url: base.url.replace('playback', 'playback_extra') }
  ]) assert.equal(sample('start', { ...base, ...fields }), undefined)
  const state = fixture()
  send(state, 'start', { type: 'media', method: 'POST', initiator: 'https://youtube.com' })
  assert.deepEqual(state.pending, [{ id: '1', host, start: 10 }])
})

test('latency to first response, not completion, distinct terminal events', () => {
  const state = fixture()
  finish(state, 2999)
  finish(state, 3000)
  send(state, 'done', { statusCode: 206 })
  finish(state, 3001)
  assert.deepEqual(suspects(state.journal), [])
  finish(state, 3100)
  assert.deepEqual(suspects(state.journal), [{ host, network: 0, server: 0, slow: 3, lastAt: 90000 }])
})

test('ignore seeks, auth errors, redirects, cache and local failures', () => {
  const state = fixture()
  for (const status of [401, 403, 407, 429]) finish(state, 5000, status)
  for (const error of ['ERR_ABORTED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_INTERNET_DISCONNECTED'])
    finish(state, 5000, 200, 'net::' + error)
  for (const stage of ['redirect', 'done']) {
    send(state, 'start')
    send(state, stage, { statusCode: 503, fromCache: stage === 'done' })
    send(state, 'done', { statusCode: 503 })
  }
  assert.deepEqual(state, fixture())
})

test('mixed failures count once, slow 5xx stays a server failure', () => {
  const state = fixture()
  finish(state, 4000, 503)
  assert.deepEqual(suspects(state.journal), [])
  send(state, 'start')
  send(state, 'error', { error: 'net::ERR_CONNECTION_RESET' })
  assert.deepEqual(suspects(state.journal), [{ host, network: 1, server: 1, slow: 0, lastAt: 90000 }])
  for (let i = 0; i < 300; i++) send(state, 'start', { requestId: String(i) })
  assert.equal(state.pending.length, 128)
})

test('worker and popup entry points, concurrent writes, restart, copy and clear', async () => {
  const events = {}
  let data = {}
  const disk = {}
  const session = {
    async get() { return structuredClone(data) },
    async set(value) { await new Promise(resolve => setImmediate(resolve)); data = structuredClone(value) },
    async remove(key) { delete data[key] }
  }
  const local = {
    async get() { return structuredClone(disk) },
    async set(value) { Object.assign(disk, structuredClone(value)) },
    async remove(keys) { for (const key of [keys].flat()) delete disk[key] }
  }
  let receive
  const runtime = {
    id: 'test',
    onMessage: { addListener(fn) { receive = fn } },
    sendMessage(cmd) { return new Promise(resolve => receive(cmd, { id: 'test' }, resolve)) }
  }
  const names = ['onBeforeRequest', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']
  const webRequest = Object.fromEntries(names.map(name => [name, {
    addListener(fn, filter, extra) {
      assert.equal(extra, undefined)
      assert.deepEqual(filter.urls, ['https://*.googlevideo.com/videoplayback*'])
      events[name] = fn
    }
  }]))
  globalThis.chrome = { runtime, storage: { session, local }, webRequest }
  await import('../extension/worker.mjs')
  const requests = Array.from({ length: 12 }, (_, i) => ({
    ...base, requestId: String(i), tabId: i + 1,
    url: i < 8 ? base.url : base.url.replace('rr1', 'rr2')
  }))
  requests.forEach(events.onBeforeRequest)
  await runtime.sendMessage('list')
  assert.equal(data.monitor.pending.length, 12)
  await import('../extension/worker.mjs?restart')
  for (const d of requests) events.onErrorOccurred({ ...d, error: 'net::ERR_TIMED_OUT' })
  assert.deepEqual((await runtime.sendMessage('list')).map(r => r.network), [8, 4])
  assert.deepEqual(data.monitor, empty())
  assert.deepEqual(disk.journal[host], { network: 8, server: 0, slow: 0, lastAt: 10 })
  const before = structuredClone(disk)
  for (let i = 0; i < 250; i++) {
    events.onBeforeRequest(base)
    events.onResponseStarted({ ...base, statusCode: 206, timeStamp: 20 })
    events.onCompleted({ ...base, statusCode: 206, timeStamp: 50000 })
  }
  events.onBeforeRequest(base)
  await runtime.sendMessage('list')
  assert.deepEqual(disk, before)
  assert.doesNotMatch(JSON.stringify([data, disk]), /secret|youtube|videoplayback|https:/)
  data = {}
  await import('../extension/worker.mjs?browserRestart')
  events.onCompleted({ ...base, statusCode: 500 })
  assert.deepEqual((await runtime.sendMessage('list')).map(r => r.network), [8, 4])
  assert.deepEqual(disk, before)

  const nodes = {}
  let copied
  globalThis.document = {
    querySelector(selector) { return nodes[selector] ??= this.createElement() },
    createElement() { return {
      children: [], append(...args) { this.children.push(...args) },
      replaceChildren() { this.children = [] }
    } }
  }
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { async writeText(text) { copied = text } }, configurable: true
  })
  await import('../extension/popup.mjs')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nodes.ul.children.length, 2)
  await nodes['#copy'].onclick()
  assert.equal(copied, host + '\n' + host.replace('rr1', 'rr2'))
  events.onBeforeRequest(base)
  const hidden = { ...base, requestId: '42', url: base.url.replace('rr1', 'rr3') }
  events.onBeforeRequest(hidden)
  events.onCompleted({ ...hidden, statusCode: 500 })
  await nodes['#clear'].onclick()
  assert.deepEqual(disk, {})
  assert.deepEqual(data, {})
  assert.equal(nodes['#copy'].disabled, true)
  assert.equal(nodes.ul.children.length, 0)
  events.onCompleted({ ...base, statusCode: 500 })
  await runtime.sendMessage('list')
  assert.deepEqual(data.monitor, empty())

  await import('../extension/worker.mjs?afterClear')
  assert.deepEqual(await runtime.sendMessage('list'), [])
  assert.deepEqual(disk, {})

  data = { monitor: { pending: [{ id: '1', host, start: 10 }], recent: [
    null, { host, reason: 'network' }, { host, reason: 'server' },
    { host: base.url, reason: 'slow' }, { host, reason: 'invalid' }
  ] } }
  await import('../extension/worker.mjs?upgrade')
  const migrated = [{ host, network: 1, server: 1, slow: 0, lastAt: null }]
  assert.deepEqual(await runtime.sendMessage('list'), migrated)
  assert.deepEqual(Object.keys(disk.journal), [host])
  assert.equal('recent' in data.monitor, false)
  // Simulate interruption after the local write but before session cleanup.
  data.monitor.recent = [{ host, reason: 'network' }, { host, reason: 'server' }]
  await import('../extension/worker.mjs?again')
  assert.deepEqual(await runtime.sendMessage('list'), migrated)
  events.onCompleted({ ...base, statusCode: 503, timeStamp: 12345 })
  assert.deepEqual(await runtime.sendMessage('list'), [{ ...migrated[0], server: 2, lastAt: 12345 }])
  await runtime.sendMessage('clear')
  assert.deepEqual(disk, {})
  assert.deepEqual(data, {})
})

test('hidden episodes accumulate independently and retain the latest time', () => {
  const journal = {}
  const other = host.replace('rr1', 'rr2')
  record(journal, { host, reason: 'slow', time: 100 })
  record(journal, { host, reason: 'slow', time: 200 })
  record(journal, { host, reason: 'network', time: 300 })
  record(journal, { host: other, reason: 'server', time: 400 })
  assert.deepEqual(suspects(journal), [])
  record(journal, { host, reason: 'server', time: 250 })
  assert.deepEqual(suspects(journal), [{ host, network: 1, server: 1, slow: 2, lastAt: 300 }])
})
