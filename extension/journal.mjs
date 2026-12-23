import { blocked, ignoredRequest, localHost } from './traffic.mjs'

export const STEP = 15 * 60_000
export const WEEK = 7 * 86400_000
export const origins = ['https://*/*', 'http://*/*']
export const bucket = (time) => Math.floor(time / STEP) * STEP
const skipped = new Set(['ERR_ABORTED', 'ERR_CACHE_MISS'])
const changes = new Set(['ERR_NETWORK_CHANGED', 'ERR_NETWORK_IO_SUSPENDED', 'ERR_INTERNET_DISCONNECTED'])
const types = new Map(
  Object.entries({
    main_frame: 'Страницы',
    sub_frame: 'Фреймы',
    media: 'Медиа',
    image: 'Картинки',
    xmlhttprequest: 'API',
    script: 'Скрипты',
    stylesheet: 'Стили',
    font: 'Шрифты',
  }),
)

export function classify(d, responseStatus) {
  if (!Number.isInteger(d.tabId) || d.tabId < 0 || d.fromCache || d.incognito) return
  let url
  try {
    url = new URL(d.url)
  } catch {
    return
  }
  if (!['https:', 'http:'].includes(url.protocol) || ignoredRequest(d, url)) return
  const host = url.hostname
  let site
  try {
    const source = d.type === 'main_frame' ? url : new URL(d.initiator)
    if (['https:', 'http:'].includes(source.protocol) && !localHost(source.hostname)) site = source.hostname
  } catch {}
  // A browser policy (e.g. CORS) may reject a response after HTTP headers.
  // Don't turn an observed 403 into a second failure, or count a rejected 200 as OK.
  const rejected = d.error === 'net::ERR_FAILED' && d.type !== 'main_frame' && responseStatus >= 200
  const status = rejected ? responseStatus : d.statusCode
  let code
  if (d.error && !rejected) {
    code = /^net::(ERR_[A-Z0-9_]+)$/.exec(d.error)?.[1]
    if (!code || skipped.has(code) || blocked(d.error)) return
  } else if (status === 429 || (status >= 500 && status < 600)) code = 'HTTP_' + status
  else if (rejected || !(status >= 200 && status < 400)) return
  const media =
    d.type === 'xmlhttprequest' &&
    ((/^\/videoplayback(?:\/|$)/.test(url.pathname) && /(^|\.)(?:googlevideo|c\.youtube)\.com$/.test(host)) ||
      (host === 'video.twimg.com' && /\.(m4s|mp4|ts|m3u8)$/i.test(url.pathname)))
  return {
    host,
    site,
    time: d.timeStamp,
    kind: media ? 'Медиа' : (types.get(d.type) ?? 'Прочее'),
    code,
    change: changes.has(code),
  }
}

export function add(block, { host, site, time, kind, code }) {
  // Prefix keys so even single-label hostnames cannot shadow object properties.
  const row = (block['@' + host] ??= { total: 0, failed: 0, last: 0, types: {}, codes: {} })
  const pair = (row.types[kind] ??= [0, 0])
  pair[0]++
  row.total++
  if (code) {
    if (site && time >= row.last) row.site = site
    row.failed++
    pair[1]++
    row.last = Math.max(row.last, time)
    row.codes[code] = (row.codes[code] ?? 0) + 1
    const byKind = ((row.byType ??= {})[kind] ??= {})
    byKind[code] = (byKind[code] ?? 0) + 1
    const last = (row.lastByType ??= {})
    last[kind] = Math.max(last[kind] ?? 0, time)
  }
}

export function group(host) {
  return /(^|\.)(googlevideo\.com|youtube\.com|ytimg\.com|youtube-nocookie\.com|youtubei\.googleapis\.com)$/.test(
    host,
  )
    ? 'YouTube'
    : host
}
export function summarize(blocks, now, hours, filter = 'Все', domain = '') {
  const size = hours === 24 ? 4 * STEP : hours === 168 ? 24 * 4 * STEP : STEP
  const length = (hours * 3600000) / size
  const end =
    Math.floor((now - new Date(now).getTimezoneOffset() * 60000) / size) * size +
    new Date(now).getTimezoneOffset() * 60000 +
    size
  const start = end - length * size
  const points = Array.from({ length }, (_, i) => ({ time: start + i * size, total: 0, failed: 0 }))
  const rows = new Map()
  for (const [key, block] of Object.entries(blocks)) {
    const time = Number(key.slice(1))
    if (!key.startsWith('b') || !(time >= start && time < end)) continue
    const point = points[Math.floor((time - start) / size)]
    for (const [label, data] of Object.entries(block)) {
      const host = label.slice(1),
        name = domain ? host : group(host)
      if (domain && group(host) !== domain) continue
      const [n, f] = filter === 'Все' ? [data.total, data.failed] : (data.types[filter] ?? [0, 0])
      if (!n) continue
      point.total += n
      point.failed += f
      if (!rows.has(name))
        rows.set(name, { name, total: 0, failed: 0, last: 0, codes: {}, types: {}, hosts: new Set() })
      const row = rows.get(name)
      row.total += n
      row.failed += f
      if (!f) continue
      row.hosts.add(host)
      if (data.site && data.last >= row.last) row.site = data.site
      row.last = Math.max(row.last, filter === 'Все' ? data.last : (data.lastByType?.[filter] ?? 0))
      for (const [code, count] of Object.entries(
        filter === 'Все' ? data.codes : (data.byType?.[filter] ?? {}),
      ))
        row.codes[code] = (row.codes[code] ?? 0) + count
      for (const [type, pair] of Object.entries(data.types))
        if (pair[1] && (filter === 'Все' || filter === type))
          row.types[type] = (row.types[type] ?? 0) + pair[1]
    }
  }
  return {
    points,
    start,
    end,
    size,
    total: points.reduce((s, p) => s + p.total, 0),
    failed: points.reduce((s, p) => s + p.failed, 0),
    rows: [...rows.values()].filter((r) => r.failed).sort((a, b) => b.failed - a.failed || b.last - a.last),
  }
}

// Old exports have no success counts or per-request timestamps. Keep them separate.
export function parseArchive(text) {
  if (typeof text !== 'string' || text.length > 200000) throw Error('Размер файла')
  const rows = []
  for (const [, host, count, days, pages, last, values] of text
    .replaceAll('\r', '')
    .matchAll(
      /^([a-z0-9._:[\]-]+) · (\d+) сб\.\n(\d+) дн\. · (\d+) ошибок открытия страницы · ([\d., :]+) · (.+)$/gim,
    )) {
    const codes = {}
    for (const [, code, n] of values.matchAll(/((?:ERR_[A-Z_0-9]+|HTTP_\d{3})) ×(\d+)/g))
      codes[code] = Number(n)
    if (Object.values(codes).reduce((a, b) => a + b, 0) !== Number(count)) throw Error('Счётчик')
    rows.push({ host, count: +count, days: +days, pages: +pages, last, codes })
  }
  if (!rows.length || rows.length > 1000) throw Error('Формат')
  return rows
}

export function parseCDN(text) {
  if (typeof text !== 'string' || text.length > 200000) throw Error('Размер файла')
  const rows = {}
  const labels = { Сеть: 'network', 'HTTP 5xx': 'server', 'Ответ ≥ 3 с': 'slow', Буферизация: 'buffering' }
  const pattern =
    /^([a-z0-9.-]+\.googlevideo\.com)\s+×(\d+)\s+(.+?)\s+(\d\d)\.(\d\d)\.(\d{4}), (\d\d):(\d\d):(\d\d)$/gim
  for (const [, host, count, details, d, m, y, h, min, s] of text.replaceAll('\r', '').matchAll(pattern)) {
    const row = {
      network: 0,
      server: 0,
      slow: 0,
      buffering: 0,
      lastAt: new Date(+y, m - 1, +d, +h, +min, +s).getTime(),
    }
    for (const [, label, n] of details.matchAll(/(Сеть|HTTP 5xx|Ответ ≥ 3 с|Буферизация) · (\d+)/g))
      row[labels[label]] = Number(n)
    if (row.network + row.server + row.slow + row.buffering !== Number(count)) throw Error('Счётчик')
    rows[host] = row
  }
  if (!Object.keys(rows).length) throw Error('Формат')
  return rows
}
