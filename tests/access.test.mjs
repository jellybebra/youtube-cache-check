import test from 'node:test'
import assert from 'node:assert/strict'
import { accessGroups, aggregateAccess, denial, noticeKind } from '../extension/access.mjs'
import { WEEK } from '../extension/journal.mjs'
const d = {
  tabId: 1,
  type: 'main_frame',
  url: 'https://shop.example/private?token=SECRET',
  timeStamp: 1234,
  statusCode: 403,
}
test('Only access refusals, scoped to a tab, without credentials or URL paths', () => {
  assert.deepEqual(denial(d), {
    site: 'shop.example',
    target: 'shop.example',
    kind: 'denied',
    status: 403,
    scope: 'page',
    time: 1234,
  })
  assert.equal(denial({ ...d, statusCode: 401 }).kind, 'auth')
  assert.equal(denial({ ...d, statusCode: 451 }).kind, 'legal')
  for (const change of [
    { tabId: -1 },
    { incognito: true },
    { statusCode: 401, type: 'xmlhttprequest' },
    { statusCode: 503 },
    { statusCode: 429 },
    { url: 'file:///private' },
  ])
    assert.equal(denial({ ...d, ...change }), undefined)
  const sender = { tab: { id: 123 }, frameId: 0, origin: 'https://video.example' }
  assert.equal(noticeKind(sender, 'cloudflare'), 'video.example')
  assert.equal(noticeKind(sender, 'private'), undefined)
  assert.equal(noticeKind({ ...sender, frameId: 2 }, 'region'), undefined)
})
test('Keep distinct sites, targets and causes with counts and expiry', () => {
  const r = denial({ ...d, type: 'image', initiator: 'https://video.example' })
  const events = aggregateAccess(
    [r, r, { ...r, time: 2000 }, { ...r, kind: 'legal', status: 451 }, denial(d), { ...r, time: 0 }],
    WEEK + 10,
  )
  assert.equal(events.length, 3)
  assert.equal(accessGroups(events, 0, 'request', 'shop')[0].count, 4)
  assert.equal(accessGroups(events, 0, 'page', 'shop')[0].count, 1)
  assert.equal(accessGroups(events, 0, 'page', 'video').length, 0)
  assert.equal(accessGroups(events, 1500, 'all', '')[0].last, 2000)
  assert.deepEqual(aggregateAccess(events, WEEK + 3000), [])
  assert.equal(
    aggregateAccess(
      Array.from({ length: 1210 }, (_, i) => ({ ...r, target: i + '.example' })),
      3000,
    ).length,
    1200,
  )
})
