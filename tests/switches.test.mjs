import test from 'node:test'
import assert from 'node:assert/strict'
import { policy, observe, recent, update, result, expectedProbe, WINDOW } from '../extension/switches.mjs'
import { empty, apply } from '../extension/monitor.mjs'
import { pickEdge } from '../extension/recovery.mjs'
import { switchLine } from '../src/report.mjs'

const host = 'rr2---sn-edge-a.googlevideo.com'
const target = 'rr8---sn-edge-b.googlevideo.com'
const allowed = host.replace('rr2', 'rr1')
const rules = policy({ verified: true, groups: ['edge-a'], exceptions: [allowed], excluded: [target] })
const req = { id: 'private', tab: 1, frame: 0, document: 'secret', host, time: 100 }
const error = { ...req, stage: 'error', network: true, refusal: 'ERR_CONNECTION_RESET', time: 130 }
function start(m, event = req, current = rules) {
  const x = { ...event, stage: 'start' }
  observe(m, x, current, 'active')
  apply(m, x)
}
function skip(m) {
  start(m)
  return observe(m, error, rules, 'active')
}
test('exact exceptions, narrow groups and allowed TCP edges', () => {
  assert.equal(rules.reason(host), 'edge-a')
  assert.equal(rules.reason(target), 'host')
  for (const other of [
    allowed,
    host.replace('rr2', 'r2'),
    host + '.example.org',
    host.replace('edge-a', 'edge-aa'),
    host.replace('googlevideo', 'c.youtube'),
  ])
    assert.equal(rules.includes(other), false)
  const d = { method: 'GET', url: 'https://' + host + '/generate_204', initiator: 'https://www.youtube.com' }
  assert(expectedProbe(d, rules))
  for (const change of [
    { method: 'POST' },
    { url: d.url + 'a' },
    { initiator: 'https://fakeyoutube.com' },
    { url: d.url.replace(host, allowed) },
  ])
    assert(!expectedProbe({ ...d, ...change }, rules))
  assert(!expectedProbe(d, policy({ groups: ['edge-a'] })))
})
test('expected refusal does not remain a stall suspect, fallback response contains no identifiers', () => {
  const m = empty(),
    action = skip(m)
  assert.deepEqual(m.pending, [])
  assert.deepEqual(m.evidence, [])
  const rows = update([], action, '1.2.3', 140)
  const second = { ...req, id: 'other', host: allowed, time: 142 }
  start(m, second)
  assert.equal(pickEdge(m, { ...req, start: 100, time: 4500 }, rules), allowed)
  const response = observe(m, { ...second, time: 405, status: 206, stage: 'response' }, rules, 'active')
  const [row] = update(rows, response, '1.2.3', 406)
  assert.equal(row.target, allowed)
  assert.equal(row.ms, 275)
  assert.equal(result(row, 430), 'HTTP 206 через 275 мс')
  assert.doesNotMatch(
    JSON.stringify(row) + switchLine(row, 430),
    /secret|private|document|frame|tab|videoplayback/,
  )
  assert(!switchLine(row, 430).includes(row.key))
  assert.equal(m.waiting.length, 0)
})
test('do not link parallel requests, other documents, cached or unsuccessful responses', () => {
  for (const change of [
    { tab: 2 },
    { document: 'b' },
    { frame: 2 },
    { time: 105 },
    { host },
    { cached: true },
    { status: 403 },
    { time: WINDOW + 140 },
  ]) {
    const m = empty()
    skip(m)
    const second = { ...req, host: allowed, id: '2', time: 140, status: 200, ...change }
    start(m, second)
    assert.equal(
      observe(m, { ...second, stage: 'response', time: Math.max(second.time, 200) }, rules, 'active'),
      undefined,
    )
  }
})
test('late, unverified, previously answered requests and profile changes keep their errors', () => {
  for (const [current, generation, alter] of [
    [policy({ groups: ['edge-a'] }), 'active', {}],
    [rules, 'other', {}],
    [rules, 'active', { responded: true }],
    [rules, 'active', { reason: 'slow' }],
  ]) {
    const m = empty()
    start(m)
    Object.assign(m.pending[0], alter)
    assert(!observe(m, error, current, generation))
    assert.equal(apply(m, error).reason, 'network')
  }
})
test('limit and expire history and keep unknown outcomes distinct', () => {
  const m = empty(),
    row = skip(m).skip
  assert.match(result(row, 200), /Ждём/)
  assert.match(result(row, 130 + WINDOW), /12 с/)
  assert.equal(recent(Array(202).fill(row), 140).length, 200)
  assert.equal(recent([row], 8 * 86400000).length, 0)
})
