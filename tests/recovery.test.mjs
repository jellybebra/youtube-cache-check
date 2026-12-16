import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watch, rule, pickEdge, report, combine, probe } from '../extension/recovery.mjs'
import { add, classify, summarize, bucket } from '../extension/journal.mjs'
import { empty, sample } from '../extension/monitor.mjs'

const host = 'rr4---sn-example.googlevideo.com'
const video = 'https://www.youtube.com/watch?v=XXXXXXXXXXX'
const stall = { start: 5, time: 4010, tab: 9, frame: 0, document: 'a' }
test('only one observed host in the same stalled document, no broad rules', () => {
  const state = empty()
  const item = { ...stall, host, start: 2 }
  state.pending.push(item, { ...item, document: 'other', host: host.replace('4', '1') })
  assert.equal(pickEdge(state, stall, []), host)
  assert.equal(pickEdge(state, stall, [host]), undefined)
  state.pending.push({ ...item, host: host.replace('4', '2') })
  assert.equal(pickEdge(state, stall, []), undefined)
  assert.equal(watch(video), 'XXXXXXXXXXX')
  for (const url of [
    video.replace('www', 'bad'),
    video.replace('watch', 'shorts'),
    'https://www.youtube.com/watch',
  ])
    assert.equal(watch(url), undefined)
  assert.throws(() => rule(1, 'www.youtube.com'))
  assert.throws(() => rule(0, host))
  const { condition } = rule(99, host)
  assert.deepEqual(condition.tabIds, [99])
  assert.equal(condition.urlFilter, '|https://' + host + '/videoplayback^')
  assert.deepEqual(condition.initiatorDomains, ['youtube.com'])
})
test('icon uses the requesting site, playback aliases are tracked, no links saved', () => {
  const now = Date.now(),
    alias = host.replace('googlevideo', 'c.youtube')
  const d = {
    url: 'https://' + alias + '/videoplayback?secret',
    tabId: 9,
    requestId: 'a',
    method: 'GET',
    initiator: video,
    type: 'xmlhttprequest',
    error: 'net::ERR_EMPTY_RESPONSE',
    timeStamp: now,
  }
  const b = {}
  add(b, classify(d))
  const stat = summarize({ ['b' + bucket(now)]: b }, now, 24, 'Медиа', 'YouTube')
  assert.equal(stat.rows[0].site, 'www.youtube.com')
  assert.equal(sample('error', d).host, alias)
  assert.doesNotMatch(JSON.stringify(b), /secret|watch|XXXX/)
})
test('reports preserve separate outcomes and reject arbitrary probes', async () => {
  const row = { network: 3, server: 0, slow: 0, retry: { status: 'Видео продолжилось', at: 10 } }
  const j = combine({ [host]: row }, { [host]: { network: 1, slow: 1, lastAt: 9 } })
  assert.equal(j[host].network, 4)
  const text = report([{ ...j[host], host }], { version: '1', excluded: [host] }, [])
  assert.match(text, /Видео продолжилось/)
  assert.match(text, /исключён/)
  await assert.rejects(probe('example.com'))
})
