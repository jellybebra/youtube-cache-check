import test from 'node:test'
import assert from 'node:assert/strict'
import { add, bucket, classify, group, parseArchive, summarize, WEEK } from '../extension/journal.mjs'
const now = Date.now()
const req = {
  url: 'https://video.twimg.com/test.mp4?token=secret',
  tabId: 1,
  type: 'xmlhttprequest',
  timeStamp: now,
  statusCode: 206,
}
test('count successes, media and errors without keeping URLs or query strings', () => {
  const sample = classify(req)
  assert.equal(sample.kind, 'Медиа')
  assert.equal(sample.host, 'video.twimg.com')
  assert.doesNotMatch(JSON.stringify(sample), /secret|mp4/)
  assert.equal(classify({ ...req, error: 'net::ERR_NETWORK_CHANGED' }).change, true)
  assert.equal(classify({ ...req, statusCode: 429 }).code, 'HTTP_429')
  for (const fields of [
    { incognito: true },
    { tabId: -1 },
    { statusCode: 403 },
    { fromCache: true },
    { error: 'net::ERR_ABORTED' },
    { error: 'net::ERR_BLOCKED_BY_ORB' },
  ])
    assert.equal(classify({ ...req, ...fields }), undefined)
})
test('domain, category and time windows use consistent denominators', () => {
  const b = {}
  for (const change of [
    {},
    { statusCode: 503 },
    { type: 'main_frame', error: 'net::ERR_FAILED' },
    { url: 'https://www.youtube.com/' },
    { url: 'https://rr1.googlevideo.com/videoplayback', statusCode: 502 },
  ])
    add(b, classify({ ...req, ...change }))
  const blocks = { ['b' + bucket(now)]: b, ['b' + bucket(now - WEEK - 1000)]: b }
  const stats = summarize(blocks, now, 24)
  assert.deepEqual([stats.total, stats.failed, stats.points.length], [5, 3, 24])
  assert.equal(stats.rows[0].types['Страницы'], 1)
  const media = summarize(blocks, now, 168, 'Медиа')
  assert.deepEqual([media.total, media.failed, media.points.length], [3, 2, 7])
  assert.deepEqual(media.rows[0].codes, { HTTP_503: 1 })
  const detail = summarize(blocks, now, 6, 'Все', 'YouTube')
  assert.deepEqual([detail.total, detail.failed, detail.rows[0].name], [2, 1, 'rr1.googlevideo.com'])
  assert.equal(group('notyoutube.com'), 'notyoutube.com')
})
test('old exports are separate from charts, and truncated counts are rejected', () => {
  const t =
    'demo.example · 2 сб.\r\n1 дн. · 0 ошибок открытия страницы · 14.12.2026, 12:32:42 · ERR_TIMED_OUT ×2'
  assert.equal(parseArchive(t)[0].codes.ERR_TIMED_OUT, 2)
  assert.throws(() => parseArchive(t.slice(0, -1)))
  assert.throws(() => parseArchive('not a journal'))
})

test('CDN migration keeps delays and errors without mixing them into the graph', async () => {
  const { parseCDN } = await import('../extension/journal.mjs')
  const text = 'rr2.googlevideo.com ×3 Ответ ≥ 3 с · 2 Сеть · 1 16.12.2026, 13:38:53'
  const row = parseCDN(text)['rr2.googlevideo.com']
  assert.deepEqual([row.slow, row.network], [2, 1])
  assert.throws(() => parseCDN(text.replace('×3', '×2')))
})
