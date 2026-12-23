import test from 'node:test'
import assert from 'node:assert/strict'
import { classify } from '../extension/journal.mjs'
import { denial, noticeKind } from '../extension/access.mjs'
import { sampleGoogle } from '../extension/gemini.mjs'

const request = {
  url: 'https://play.google.com/store/apps',
  type: 'xmlhttprequest',
  tabId: 7,
  timeStamp: 123,
  statusCode: 200,
}

function excluded(d) {
  assert.equal(classify(d), undefined, d.url)
  assert.equal(classify({ ...d, error: 'net::ERR_CONNECTION_RESET' }), undefined, d.url)
  assert.equal(denial({ ...d, statusCode: 403 }), undefined, d.url)
}

test('LAN targets never enter totals, failures or access notices', () => {
  for (const host of [
    'localhost:3000',
    'app.localhost.',
    'printer',
    'nas.lan',
    'mac.local',
    'vpn.internal',
    'router.home.arpa',
    '127.1',
    '2130706433',
    '0.0.0.0',
    '10.0.3.8',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.1.1',
    '100.64.1.2',
    '[::]',
    '[::1]',
    '[fe80::a]',
    '[fd23:45::7]',
    '[fc00::7]',
    '[::ffff:192.168.0.1]',
  ]) {
    const url = 'http://' + host
    excluded({ ...request, url, type: 'main_frame' })
    excluded({ ...request, url })
    assert.equal(noticeKind({ origin: url, tab: { id: 7 }, frameId: 0 }, 'denied'), undefined)
  }
  for (const ip of ['192.168.0.2', '::1', '::ffff:10.1.3.4', 'fe80::3']) excluded({ ...request, ip })
  for (const host of [
    '172.32.0.1',
    '100.128.0.1',
    'localhost.example',
    '[2606:4700::1111]',
    '[::ffff:8.8.8.8]',
  ])
    assert.ok(classify({ ...request, url: 'https://' + host }))
  const remote = { ...request, initiator: 'http://nas.lan' }
  assert.equal(classify(remote).site, undefined)
  assert.equal(denial({ ...remote, statusCode: 403 }).site, 'play.google.com')
})

test('tracker exclusions apply to subrequests, never a whole store, API or CDN', () => {
  for (const target of [
    'play.google.com/log?format=json',
    'telemetry.music.yandex.net/report',
    'static.doubleclick.net/x',
    'www.googleadservices.com/x',
    'mc.yandex.ru/watch/1',
    'chatgpt.com/ces/v1/telemetry/events',
    'grok.com/api/log_metric',
    'www.youtube.com/youtubei/v1/log_event',
    'api.x.com/1.1/jot/client_event.json',
  ]) {
    const url = 'https://' + target
    excluded({ ...request, url })
    assert.ok(classify({ ...request, url, type: 'main_frame' }))
  }
  for (const type of ['ping', 'csp_report']) excluded({ ...request, type })
  excluded({ ...request, initiator: 'chrome-extension://other' })
  for (const target of [
    'play.google.com/store',
    'play.google.com/login',
    'grok.com/api/chat',
    'api.x.com/graphql',
    'strm-m9-1.strm.yandex.net/audio',
    'notdoubleclick.net/click',
    'video.twimg.com/a.mp4',
  ]) {
    const d = { ...request, url: 'https://' + target }
    assert.ok(classify(d))
    assert.equal(classify({ ...d, error: 'net::ERR_CONNECTION_CLOSED' }).code, 'ERR_CONNECTION_CLOSED')
    assert.ok(denial({ ...d, statusCode: 403 }))
  }
})

test('distinguish browser decisions from transport failures and HTTP errors', () => {
  const failed = { ...request, error: 'net::ERR_FAILED' }
  assert.equal(classify(failed).code, 'ERR_FAILED')
  assert.equal(classify({ ...failed, type: 'main_frame' }, 200).code, 'ERR_FAILED')
  for (const status of [200, 206, 403, 451]) assert.equal(classify(failed, status), undefined)
  for (const status of [429, 503]) assert.equal(classify(failed, status).code, 'HTTP_' + status)
  assert.equal(classify({ ...request, error: 'net::ERR_CONNECTION_RESET' }, 200).code, 'ERR_CONNECTION_RESET')
  for (const error of ['net::ERR_BLOCKED_BY_CLIENT', 'net::ERR_BLOCKED_BY_CSP', 'net::ERR_BLOCKED_BY_ORB']) {
    assert.equal(classify({ ...request, error }), undefined)
    assert.equal(
      sampleGoogle({
        ...request,
        error,
        url: 'https://gemini.google.com/StreamGenerate',
        initiator: 'https://gemini.google.com',
        frameId: 0,
        documentId: 'doc',
      }),
      undefined,
    )
  }
})
