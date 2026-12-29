import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, buffering, empty, expire, record, sample, suspects } from '../extension/monitor.mjs'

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
  assert.deepEqual(state.pending, [{ id: '1', host, start: 10, tab: 1, frame: 0, document: undefined }])
})

test('latency to first response, not completion, distinct terminal events', () => {
  const state = fixture()
  finish(state, 2999)
  finish(state, 3000)
  send(state, 'done', { statusCode: 206 })
  finish(state, 3001)
  assert.equal(suspects(state.journal)[0].total, 2)
  finish(state, 3100)
  assert.deepEqual(suspects(state.journal), [{ host, network: 0, server: 0, slow: 3, total: 3, lastAt: 3110 }])
})

test('ignore seeks, auth errors, redirects, cache and local failures', () => {
  const state = fixture()
  for (const status of [401, 403, 407, 429]) finish(state, 5000, status)
  for (const error of ['ERR_ABORTED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_INTERNET_DISCONNECTED'])
    finish(state, 50, 200, 'net::' + error)
  for (const stage of ['redirect', 'done']) {
    send(state, 'start')
    send(state, stage, { statusCode: 503, fromCache: stage === 'done' })
    send(state, 'done', { statusCode: 503 })
  }
  assert.deepEqual(state.journal, {})
  assert.equal(state.pending.length, 0)
})

test('mixed failures count once, slow 5xx stays a server failure', () => {
  const state = fixture()
  finish(state, 4000, 503)
  assert.equal(suspects(state.journal)[0].total, 1)
  send(state, 'start')
  send(state, 'error', { error: 'net::ERR_CONNECTION_RESET' })
  assert.deepEqual(suspects(state.journal), [{ host, network: 1, server: 1, slow: 0, total: 2, lastAt: 4010 }])
  for (let i = 0; i < 300; i++) send(state, 'start', { requestId: String(i) })
  assert.equal(state.pending.length, 128)
})

test('worker, concurrent writes, restart, legacy pause migration and clear', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10 })
  const events = {}
  let data = {}
  const disk = {}
  const session = {
    async get() { return structuredClone(data) },
    async set(value) { await new Promise(resolve => setImmediate(resolve)); data = structuredClone(value) },
    async remove(key) { delete data[key] }
  }
  const local = {
    async getBytesInUse(){return 0}, async setAccessLevel(){},
    async get() { return structuredClone(disk) },
    async set(value) { Object.assign(disk, structuredClone(value)) },
    async remove(keys) { for (const key of [keys].flat()) delete disk[key] }
  }
  let receive
  const runtime = {
    id: 'test', getURL: f=>'chrome-extension://test/'+f,
    onMessage: { addListener(fn) { receive = fn } },
    sendMessage(cmd) { return new Promise(resolve => receive(typeof cmd==='string'?{type:cmd}:cmd, {id:'test',url:runtime.getURL('popup.html')}, resolve)) }
  }
  const names = ['onHeadersReceived', 'onBeforeRequest', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']
  const webRequest = Object.fromEntries(names.map(name => [name, {
    addListener(fn, filter, extra) {
      assert.equal(extra, undefined)
      if (filter.urls[0].includes('gemini.google.com')) {
        assert.deepEqual(filter.types,['xmlhttprequest'])
        return
      }
      if (filter.urls[0].includes('googlevideo')) {
        assert.deepEqual(filter.urls, ['https://*.googlevideo.com/videoplayback*','https://*.c.youtube.com/videoplayback*'])
        events[name]=fn
      } else {
        assert.deepEqual(filter.urls,['https://*/*','http://*/*'])
        if (name==='onHeadersReceived') return
        if (name==='onErrorOccurred') { events[name]=fn; return }
        const cdn=events[name]
        events[name]=d=>{cdn(d);fn(d)}
      }
    }
  }]))
  globalThis.self={addEventListener(){}}
  globalThis.chrome = { runtime, scripting:{async getRegisteredContentScripts(){return []}},
    tabs:{onRemoved:{addListener(){}},onUpdated:{addListener(){}}},
    declarativeNetRequest:{async getSessionRules(){return []}}, permissions:{async contains(){return false},onAdded:{addListener(){}},onRemoved:{addListener(){}}},
    alarms:{async get(){return {}},onAlarm:{addListener(){}}}, storage: { session, local, onChanged: { addListener() {} } }, webRequest }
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
  assert.deepEqual((await runtime.sendMessage('list')).rows.map(r => r.network), [8, 4])
  assert.deepEqual(data.monitor.pending, [])
  assert.deepEqual(disk.journal[host], { network: 8, server: 0, slow: 0, lastAt: 10 })
  const before = structuredClone(disk)
  for (let i = 0; i < 250; i++) {
    events.onBeforeRequest(base)
    events.onResponseStarted({ ...base, statusCode: 206, timeStamp: 20 })
    events.onCompleted({ ...base, statusCode: 206, timeStamp: 50000 })
  }
  events.onBeforeRequest(base)
  await runtime.sendMessage('list')
  assert.deepEqual(disk.journal, before.journal)
  assert.doesNotMatch(JSON.stringify([data, disk]), /secret|videoplayback|https:/)
  assert.doesNotMatch(JSON.stringify([data, disk.journal]), /youtube/)
  data = {}
  await import('../extension/worker.mjs?browserRestart')
  events.onCompleted({ ...base, statusCode: 500 })
  assert.deepEqual((await runtime.sendMessage('list')).rows.map(r => r.network), [8, 4])
  assert.deepEqual(disk.journal, before.journal)

  assert.equal(disk.b0['@'+host].total,259)
  assert.equal(disk.b0['@'+host].failed,9)
  const labels = ['ERR_NETWORK_CHANGED', 'ERR_NETWORK_IO_SUSPENDED', 'ERR_INTERNET_DISCONNECTED']
  const saved = structuredClone(disk.b0)
  for (const code of labels) {
    events.onErrorOccurred({ ...base, error: 'net::' + code })
    events.onErrorOccurred({ ...base, requestId: 'other', error: 'net::' + code })
  }
  await runtime.sendMessage('list')
  assert.deepEqual(disk.events.map(e => e.label), labels)
  assert.deepEqual(disk.b0, saved)
  disk.paused=true
  await import('../extension/worker.mjs?legacyPause')
  events.onBeforeRequest(base)
  events.onErrorOccurred({...base,error:'net::ERR_FAILED'})
  await runtime.sendMessage('list')
  assert.equal(disk.paused,undefined)
  assert.equal(disk.b0['@'+host].failed,10)
  events.onBeforeRequest(base)
  const hidden = { ...base, requestId: '42', url: base.url.replace('rr1', 'rr3') }
  events.onBeforeRequest(hidden)
  events.onCompleted({ ...hidden, statusCode: 500 })
  await runtime.sendMessage('clear')
  assert.deepEqual(disk, {})
  assert.deepEqual(data.monitor, { ...empty(), clearedAt: 10 })

  events.onCompleted({ ...base, statusCode: 500 })
  await runtime.sendMessage('list')
  await runtime.sendMessage('clear')
  assert.deepEqual(data.monitor.pending, [])

  await import('../extension/worker.mjs?afterClear')
  assert.deepEqual((await runtime.sendMessage('list')).rows, [])
  assert.deepEqual(disk, {})

  data = { monitor: { pending: [{ id: '1', host, start: 10 }], recent: [
    null, { host, reason: 'network' }, { host, reason: 'server' },
    { host: base.url, reason: 'slow' }, { host, reason: 'invalid' }
  ] } }
  await import('../extension/worker.mjs?upgrade')
  const migrated = [{ host, network: 1, server: 1, slow: 0, total: 2, lastAt: null }]
  assert.deepEqual((await runtime.sendMessage('list')).rows, migrated)
  assert.deepEqual(Object.keys(disk.journal), [host])
  assert.equal('recent' in data.monitor, false)
  // Simulate interruption after the local write but before session cleanup.
  data.monitor.recent = [{ host, reason: 'network' }, { host, reason: 'server' }]
  await import('../extension/worker.mjs?again')
  assert.deepEqual((await runtime.sendMessage('list')).rows, migrated)
  events.onCompleted({ ...base, statusCode: 503, timeStamp: 12345 })
  assert.deepEqual((await runtime.sendMessage('list')).rows, [{ ...migrated[0], server: 2, total: 3, lastAt: 12345 }])
  await runtime.sendMessage('clear')
  assert.deepEqual(disk, {})
  assert.deepEqual(data.monitor, { ...empty(), clearedAt: 10 })

  const report = (tabId, start) => new Promise(resolve => {
    receive({ type: 'buffering', start, time: start + 4000 },
      { id: 'test', frameId: 0, tab: { id: tabId } }, resolve)
  })
  events.onBeforeRequest(base)
  events.onErrorOccurred({ ...base, timeStamp: 1100, error: 'net::ERR_ABORTED' })
  await report(2, 20)
  await report(1, 20)
  await report(1, 20)
  const snapshot = await runtime.sendMessage('list')
  assert.equal(snapshot.unknown, 1)
  assert.equal(snapshot.rows[0].buffering, 1)
  assert.equal(snapshot.rows[0].total, 1)
  await runtime.sendMessage('clear')
  await report(1, 5)
  assert.deepEqual((await runtime.sendMessage('list')).rows, [])
  let notify
  runtime.connectNative = () => ({
    onMessage: { addListener(fn) { notify = fn } },
    onDisconnect: { addListener() {} }, disconnect() {}
  })
  chrome.permissions.contains = async (q) => !!q.permissions?.includes('nativeMessaging')
  await runtime.sendMessage({type:'profile', value:true})
  notify({profile:'Test', version:'0.1.61', verified:true, groups:['example'], generation:'1'})
  await runtime.sendMessage('list')
  const media = { ...base, documentId:'private', timeStamp:20 }
  const failure = { ...media, timeStamp:25, error:'net::ERR_CONNECTION_RESET' }
  events.onBeforeRequest(media)
  events.onErrorOccurred(failure)
  events.onErrorOccurred({ ...failure, type:'other', url:'https://'+host+'/generate_204' })
  const next = { ...media, timeStamp:30, requestId:'new', url:base.url.replace('example', 'fallback') }
  events.onBeforeRequest(next)
  events.onResponseStarted({ ...next, timeStamp:70, statusCode:200 })
  const view = await runtime.sendMessage('list')
  assert.equal(view.switches.length,1)
  assert.equal(view.switches[0].ms,45)
  assert.equal(view.switches[0].target,'rr1---sn-fallback.googlevideo.com')
  assert.deepEqual(view.rows,[])
  assert.deepEqual(view.blocks,{})
  assert.doesNotMatch(JSON.stringify(disk),/secret|private|videoplayback/)
  await runtime.sendMessage('clear')
  assert.equal((await runtime.sendMessage('list')).switches.length,0)
  // A native transition can arrive before the first half-second write.
  const sendState = (network,id) => notify({
    profile:'V2DPI · '+id.slice(0,6), generation:'3', verified:true,
    network, snapshot:{id,routes:{youtube:'warp'},counts:{DNS:1}}
  })
  const a = 'aaaaaaaaaaaaaaaa', b = 'bbbbbbbbbbbbbbbb'
  sendState(a,a)
  events.onCompleted({...media,statusCode:200})
  sendState(a,b)
  events.onCompleted({...media,statusCode:503})
  sendState(b,b)
  events.onCompleted({...media,statusCode:200})
  const history=await runtime.sendMessage('list')
  const ids = Object.keys(history.networks)
  assert.equal(ids.length,2)
  assert.equal(history.blocks['b0:'+ids[0]+':'+a]['@'+host].failed,0)
  assert.equal(history.blocks['b0:'+ids[0]+':'+b]['@'+host].failed,1)
  assert.equal(history.blocks['b0:'+ids[1]+':'+b]['@'+host].total,1)
  assert.equal(history.profiles[a].routes.youtube,'warp')
  await runtime.sendMessage('clear')
  assert.deepEqual((await runtime.sendMessage('list')).blocks,{})
  await runtime.sendMessage({type:'profile', value:false})
  events.onBeforeRequest(media)
  events.onErrorOccurred(failure)
  const offline = await runtime.sendMessage('list')
  assert.equal(offline.rows[0].network,1)
  assert.equal(offline.switches.length,0)

})

test('show first incident and sort by frequency, then latest time', () => {
  const journal = {}
  const other = host.replace('rr1', 'rr2')
  record(journal, { host, reason: 'slow', time: 100 })
  assert.equal(suspects(journal)[0].total, 1)
  record(journal, { host: other, reason: 'server', time: 400 })
  assert.equal(suspects(journal)[0].host, other)
  record(journal, { host, reason: 'network', time: 300 })
  record(journal, { host, reason: 'server', time: 250 })
  assert.deepEqual(suspects(journal)[0], { host, network: 1, server: 1, slow: 1, total: 3, lastAt: 300 })
})

test('pending requests become visible, and late errors replace the delay', () => {
  for (const reason of ['network', 'server', 'slow']) {
    const state = fixture()
    send(state, 'start')
    assert.deepEqual(expire(state, 3009), [])
    for (const episode of expire(state, 3010)) record(state.journal, episode)
    assert.equal(state.journal[host].slow, 1)
    assert.deepEqual(expire(state, 3500), [])
    if (reason === 'server') send(state, 'response', { statusCode: 503, timeStamp: 3900 })
    send(state, 'error', { timeStamp: 4000, error: reason === 'network' ? 'net::ERR_TIMED_OUT' : 'net::ERR_ABORTED' })
    assert.equal(suspects(state.journal)[0].total, 1)
    assert.equal(state.journal[host][reason], 1)
  }
})

const wait = { tab: 1, frame: 0, start: 500, time: 4500 }

test('a late abort counts without a player signal, a quick abort needs a matching stall', () => {
  const state = fixture()
  send(state, 'start')
  send(state, 'error', { timeStamp: 3010, error: 'net::ERR_ABORTED' })
  assert.equal(state.journal[host].slow, 1)
  assert.equal(buffering(state, wait), undefined)

  const switched = fixture()
  send(switched, 'start', { documentId: 'original' })
  send(switched, 'error', { timeStamp: 1500, error: 'net::ERR_ABORTED' })
  send(switched, 'start', { requestId: '2', timeStamp: 1600, url: base.url.replace('rr1', 'rr2') })
  assert.deepEqual(switched.journal, {})
  for (const fields of [{ tab: 2 }, { frame: 1 }, { start: 3000, time: 7000, tab: 2 }]) {
    assert.equal(buffering(switched, { ...wait, ...fields }).reason, 'unknown')
  }
  const episode = buffering(switched, { ...wait, document: 'original' })
  assert.equal(episode.host, host)
  assert.equal(episode.reason, 'buffering')
  assert.equal(buffering(switched, wait), undefined)
})

test('unrelated or stale evidence cannot identify a CDN', () => {
  const state = fixture()
  send(state, 'start', { documentId: 'previous' })
  send(state, 'error', { timeStamp: 1200, error: 'net::ERR_ABORTED' })
  assert.equal(buffering(state, { ...wait, document: 'new' }).reason, 'unknown')
  assert.equal(buffering(state, { ...wait, start: 2400, time: 6400 }).reason, 'unknown')
  state.clearedAt = 2000
  assert.equal(buffering(state, wait), undefined)
})

test('a stuck response body counts once even when it subsequently fails', () => {
  const state = fixture()
  send(state, 'start')
  send(state, 'response', { statusCode: 206, timeStamp: 30 })
  assert.deepEqual(expire(state, 4500), [])
  record(state.journal, buffering(state, wait))
  assert.equal(state.journal[host].buffering, 1)
  send(state, 'error', { error: 'net::ERR_CONNECTION_RESET', timeStamp: 5100 })
  assert.equal(state.journal[host].buffering, 0)
  assert.equal(state.journal[host].network, 1)
  assert.equal(suspects(state.journal)[0].total, 1)
})

test('a long successful transfer needs a matching stall to count', () => {
  const state = fixture()
  send(state, 'start')
  send(state, 'response', { statusCode: 206, timeStamp: 20 })
  send(state, 'done', { statusCode: 206, timeStamp: 3900 })
  assert.deepEqual(state.journal, {})
  assert.equal(buffering(state, wait).host, host)
  send(state, 'start', { timeStamp: 20000 })
  assert.equal(state.evidence.length, 0)
})
