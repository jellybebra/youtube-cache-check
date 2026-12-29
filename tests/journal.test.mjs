import test from 'node:test'
import assert from 'node:assert/strict'
import { add, bucket, classify, group, summarize, WEEK } from '../extension/journal.mjs'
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
test('historical network changes do not affect site, chart, profile or media totals', () => {
  const block = {}
  function capture(host, kind, code, count) {
    for (let i = 0; i < count; i++)
      add(block, { host, site: 'x.com', method: 'GET', time: now, kind, code })
  }
  capture('pbs.twimg.com', 'Картинки', 'ERR_CONNECTION_REFUSED', 21)
  capture('video.twimg.com', 'Медиа', 'ERR_NETWORK_CHANGED', 10)
  capture('video.twimg.com', 'Медиа', 'ERR_CONNECTION_RESET', 3)
  capture('api.x.com', 'API', 'ERR_QUIC_PROTOCOL_ERROR', 3)
  capture('api.x.com', 'API', 'ERR_NETWORK_IO_SUSPENDED', 2)
  capture('x.com', 'Страницы', 'ERR_INTERNET_DISCONNECTED', 2)
  capture('video.twimg.com', 'Медиа', undefined, 73)
  const blocks = { ['b' + bucket(now)]: block }
  const saved = structuredClone(blocks)
  const stats = summarize(blocks, now, 24)
  const [row] = stats.rows
  const [profile] = row.comparisons.values()
  for (const result of [stats, stats.points.at(-1), row, profile])
    assert.deepEqual([result.failed, result.total], [27, 100])
  assert.equal(row.failures.length, 3)
  assert.deepEqual(row.types, { Картинки: 21, Медиа: 3, API: 3 })
  assert.deepEqual(row.codes, { ERR_CONNECTION_REFUSED: 21, ERR_CONNECTION_RESET: 3, ERR_QUIC_PROTOCOL_ERROR: 3 })
  const media = summarize(blocks, now, 24, 'Медиа')
  assert.deepEqual([media.failed, media.total], [3, 76])
  assert.deepEqual(media.rows[0].codes, { ERR_CONNECTION_RESET: 3 })
  assert.equal(summarize(blocks, now, 24, 'Страницы').total, 0)
  assert.deepEqual(blocks, saved)
})

test('one bucket preserves every network and profile, including successful requests and legacy data', async () => {
  const { blockKey } = await import('../extension/context.mjs')
  const home = '1111111111111111',
    work = '2222222222222222'
  const first = 'aaaaaaaaaaaaaaaa',
    second = 'bbbbbbbbbbbbbbbb'
  const blocks = {}
  function capture(network, variant, total, failed) {
    const key = blockKey(bucket(now), { network, variant })
    for (let i = 0; i < total; i++)
      add((blocks[key] ??= {}), {
        time: now,
        host: 'www.youtube.com',
        kind: 'Медиа',
        code: i < failed ? 'HTTP_503' : undefined,
      })
  }
  capture(home, first, 20, 2)
  capture(home, second, 80, 0)
  capture(work, first, 3, 3)
  capture('unknown', 'unknown', 2, 1)
  const stats = (scope) => summarize(blocks, now, 24, 'Медиа', '', scope)
  const all = stats()
  assert.equal(all.rows[0].comparisons.size, 4)
  assert.deepEqual([all.rows[0].total, all.rows[0].failed], [105, 6])
  assert.equal(stats({ network: home }).points.at(-1).total, 100)
  assert.equal(stats({ network: home }).points.at(-1).failed, 2)
  const healthy = stats({ network: home, variant: second })
  assert.deepEqual(healthy.rows, [])
  assert.deepEqual([healthy.failed, healthy.total, healthy.points.at(-1).total], [0, 80, 80])
  assert.equal(stats({ network: work, variant: second }).total, 0)
  assert.equal(stats({ network: 'unknown' }).failed, 1)
  assert.equal(stats({ variant: first }).total, 23)
})

test('Cudy catalogue identifies changes without storing source lists or router secrets', async () => {
  const { cudySnapshot } = await import('../extension/context.mjs')
  const sample = { revision: 34, quic: ['private.example'], passwall: { ai: ['other.example'] } }
  const one = await cudySnapshot(JSON.stringify(sample))
  assert.doesNotMatch(JSON.stringify(one), /example/)
  assert.equal(one.counts.quic, 1)
  assert.notEqual(one.id, (await cudySnapshot(JSON.stringify({ ...sample, quic: ['another.example'] }))).id)
  await assert.rejects(cudySnapshot('{"password":"oops"}'))
})

test('denials update the site, chart and profile together without duplicating 200 and 503 pages', () => {
  const network = '1111111111111111',
    variant = 'aaaaaaaaaaaaaaaa'
  const site = 'shop.example',
    key = 'b' + bucket(now) + ':' + network + ':' + variant
  const blocks = { [key]: {} },
    access = []
  for (const status of [200, 503, 403, 451, 401]) {
    const event = classify({
      ...req,
      method: 'GET',
      type: 'main_frame',
      url: 'https://shop.example/private?token=SECRET',
      statusCode: status,
    })
    if (event) add(blocks[key], event)
    access.push({
      site,
      target: site,
      network,
      variant,
      status,
      time: now,
      scope: 'page',
      kind: 'denied',
      method: 'GET',
    })
  }
  access.push({
    site,
    target: 'cdn.example',
    network,
    variant,
    status: 403,
    time: now,
    scope: 'request',
    kind: 'denied',
    count: 3,
  })
  const merged = summarize(blocks, now, 24, 'Все', '', { network, variant, access })
  const row = merged.rows[0]
  for (const part of [merged, row, merged.points.at(-1), [...row.comparisons.values()][0]]) {
    assert.equal(part.total, 8)
    assert.equal(part.failed, 8)
  }
  assert.equal(row.denied, 8)
  assert.equal(row.failures.length, 6)
  assert.equal(row.failures.reduce((sum, item) => sum + item.count, 0), row.failed)
  assert.equal(row.failures[0].host, 'cdn.example')
  assert.equal(row.failures.filter((r) => r.code === 'HTTP_200').length, 1)
  assert.equal(row.failures.find((r) => r.host === 'cdn.example').count, 3)
  assert.doesNotMatch(JSON.stringify(row.failures), /SECRET|private|token/)
  assert.equal(summarize(blocks, now, 24, 'Все', '', { network: '2222222222222222', access }).total, 0)
  assert.equal(summarize(blocks, now, 24).total, 2)
})

test('rank failures by full counts for the selected period across buckets, methods and targets', () => {
  const blocks = {}
  function capture(n, method, statusCode, age, host = 'video.twimg.com') {
    const timeStamp = now - age * 3600000
    const block = (blocks['b' + bucket(timeStamp)] ??= {})
    for (let i = 0; i < n; i++)
      add(
        block,
        classify({
          ...req,
          url: 'https://' + host + '/test.mp4?token=secret',
          method,
          statusCode,
          timeStamp,
          initiator: 'https://app.example/',
        }),
      )
  }
  capture(70, 'POST', 503, 8)
  capture(16, 'POST', 503, 1)
  capture(5, 'GET', 503, 1)
  capture(4, 'GET', 503, 1, 'cdn.example')
  capture(2, 'GET', 502, 0)
  capture(120, 'GET', 200, 0)
  const [row] = summarize(blocks, now, 24).rows
  assert.equal(row.total, 217)
  assert.equal(row.failed, 97)
  assert.deepEqual(
    row.failures.map((r) => [r.count, r.host, r.method, r.code]),
    [
      [86, 'video.twimg.com', 'POST', 'HTTP_503'],
      [5, 'video.twimg.com', 'GET', 'HTTP_503'],
      [4, 'cdn.example', 'GET', 'HTTP_503'],
      [2, 'video.twimg.com', 'GET', 'HTTP_502'],
    ],
  )
  assert.equal(summarize(blocks, now, 6).rows[0].failures[0].count, 16)
  assert.doesNotMatch(JSON.stringify(blocks), /secret|mp4|successes|errors/)
})

test('old code totals remain exact with incomplete method data and new failures', () => {
  const block = {
    '@old.example': {
      total: 35,
      failed: 35,
      last: now,
      codes: { HTTP_503: 35 },
      types: {},
      errors: [[now, 'GET', 'HTTP_503', false]],
    },
  }
  add(block, { time: now, host: 'old.example', kind: 'API', method: 'POST', code: 'HTTP_503' })
  const [row] = summarize({ ['b' + bucket(now)]: block }, now, 24).rows
  assert.deepEqual(
    row.failures.map((r) => [r.method, r.count]),
    [
      ['', 34],
      ['GET', 1],
      ['POST', 1],
    ],
  )
})
