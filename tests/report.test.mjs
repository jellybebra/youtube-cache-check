import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildReport } from '../src/report.mjs'
import { add, bucket, WEEK } from '../extension/journal.mjs'

const now = new Date(2026, 11, 20, 12).getTime()
const target = 'rr1---sn-test.googlevideo.com'
const data = () => ({
  blocks: {},
  events: [],
  access: [],
  rows: [],
  excluded: [],
  past: [],
  unknown: 0,
  all: true,
})

test('weekly export keeps totals, separates denials and merges duplicate Gemini notices', () => {
  const d = data()
  const time = now - 2 * 86400000
  const block = (d.blocks['b' + bucket(time)] = {})
  add(block, { time, host: target, site: 'www.youtube.com', kind: 'Медиа', code: 'ERR_TIMED_OUT' })
  add(block, { time, host: target, kind: 'Медиа' })
  add((d.blocks['b' + bucket(now - WEEK)] = {}), {
    time: now - WEEK,
    host: 'old.example',
    kind: 'API',
    code: 'HTTP_502',
  })
  d.access.push(
    { time, site: 'gemini.google.com', target: 'gemini.google.com', scope: 'page', kind: 'region', count: 1 },
    {
      time,
      site: 'example.org',
      target: 'api.example.org',
      scope: 'request',
      kind: 'denied',
      count: 3,
      status: 403,
    },
  )
  d.events.push({
    time,
    label: 'geminiRegion',
    requests: [{ time, host: 'gemini.google.com', code: 'HTTP 200', generate: true, doc: 'PRIVATE' }],
  })
  const text = buildReport(d, '2.4.0', now)
  assert.match(text, /Сетевые сбои · 1 из 2/)
  assert.match(text, /rr1---sn-test.googlevideo.com · 1\/2 · ERR_TIMED_OUT ×1/)
  assert.match(text, /example.org · → api.example.org · Запрос · Доступ запрещён · HTTP 403 · ×3/)
  assert.equal(text.match(/Страница · Ограничение по региону/g).length, 1)
  assert.match(text, /Генерация · HTTP 200/)
  assert.doesNotMatch(text, /PRIVATE|old.example|HTTP_502/)
})

test('current exclusions, past incidents, checks and retry results stay distinct and private', () => {
  const d = data()
  d.profile = 'PRIVATE'
  d.version = '0.1.55'
  d.events = [{ label: 'profile', time: now, profile: 'PRIVATE' }]
  d.archive = [{ host: 'old.example' }]
  d.rows = [
    {
      host: target,
      slow: 2,
      context: 'PRIVATE',
      check: { at: now, result: 'Таймаут', control: 'HTTP 204 · 99 мс' },
      retry: { at: now, status: 'Видео продолжилось' },
    },
  ]
  d.excluded = [target, 'rr2.googlevideo.com']
  d.past = [{ host: 'rr3.googlevideo.com', archivedAt: now, network: 2 }]
  const text = buildReport(d, '2.4.0', now)
  assert.match(text, /Новые —\r\nНет записей/)
  assert.match(text, /Исключены в V2DPI —\r\nrr1.*Таймаут.*HTTP 204.*Видео продолжилось\r\nrr2/)
  assert.match(text, /История YouTube —\r\nrr3.*в истории с/)
  assert.doesNotMatch(text, /PRIVATE|old.example|undefined|null/)
})

test('exports older worker snapshots during an unpacked extension upgrade', () => {
  const d = data()
  delete d.access
  d.rows = [{ host: target, slow: 1 }]
  const text = buildReport(d, '2.4.1', now)
  assert.match(text, /Сбор отказов недоступен/)
  assert.match(text, /rr1---sn-test.googlevideo.com · ответ ≥ 3 с ×1/)
})
