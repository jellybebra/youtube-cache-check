import { blockKey, contextOf, inScope } from './context.mjs'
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

export function methodOf(d) {
  return /^(GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS|CONNECT|TRACE)$/.test(d.method) ? d.method : ''
}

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
    time: Math.round(d.timeStamp),
    method: methodOf(d),
    status: code || status,
    kind: media ? 'Медиа' : (types.get(d.type) ?? 'Прочее'),
    code,
    change: changes.has(code),
  }
}

export function add(block, { host, site, time, kind, code, method }) {
  // Prefix keys so even single-label hostnames cannot shadow object properties.
  // Keep the destination for each request while counting successes and
  // denials under the same initiating site. Old @host keys stay readable.
  const source = site && group(site) !== group(host) ? '|' + site : ''
  const row = (block['@' + host + source] ??= { total: 0, failed: 0, last: 0, types: {}, codes: {} })
  const pair = (row.types[kind] ??= [0, 0])
  pair[0]++
  row.total++
  if (code) {
    if (site && time >= row.last) row.site = site
    row.failed++
    pair[1]++
    row.last = Math.max(row.last, time)
    row.codes[code] = (row.codes[code] ?? 0) + 1
    if (method) {
      const methods = ((row.methods ??= {})[code] ??= {})
      methods[method] = (methods[method] ?? 0) + 1
    }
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
// HTTP denials are captured at headers, separately from transport completions.
// A denial detected in a 2xx document changes that page's outcome, not the
// number of requests. A 429/5xx document was already a failed request.
function withAccess(blocks, access) {
  if (!access?.length) return blocks
  const result = { ...blocks }
  for (const entry of access) {
    const { network = 'unknown', variant = 'unknown', time, site, status, count = 1 } = entry
    const key = blockKey(bucket(time), { network, variant })
    if (result[key] === blocks[key]) result[key] = { ...blocks[key] }
    const block = result[key]
    const host = '@' + site
    if (block[host] === blocks[key]?.[host]) {
      const original = block[host] ?? { total: 0, failed: 0, last: 0, types: {}, codes: {} }
      const [pages = 0, failed = 0] = original.types['Страницы'] ?? []
      block[host] = {
        ...original,
        denials: [],
        available: pages - failed,
        pageFailures: { ...original.byType?.['Страницы'] },
      }
    }
    const row = block[host]
    const page = entry.scope === 'page'
    const ok = page && status >= 200 && status < 400
    const code = 'HTTP_' + status
    const bad = page && (status === 429 || (status >= 500 && status < 600))
    const matched = ok
      ? Math.min(count, row.available)
      : bad
        ? Math.min(count, row.pageFailures[code] || 0)
        : 0
    if (ok) row.available -= matched
    if (bad) row.pageFailures[code] = (row.pageFailures[code] || 0) - matched
    row.total += count - matched
    row.failed += count - (bad ? matched : 0)
    row.last = Math.max(row.last, time)
    row.denied = (row.denied || 0) + count
    row.denials.push({ entry, matched: bad ? matched : 0 })
  }
  return result
}

// The per-code totals predate method counters. Keep any unclassified remainder
// under an unknown method instead of assigning the last observed method to it.
function collectFailures(groups, host, data) {
  function record(target, method, code, reason, count) {
    if (!count) return
    const key = [target, method, code, reason].join('|')
    const group = groups.get(key) ?? { host: target, method, code, reason, count: 0 }
    group.count += count
    groups.set(key, group)
  }
  const counts = {}
  for (const [code, total] of Object.entries(data.codes)) {
    const methods = { ...data.methods?.[code] }
    let unknown = total - Object.values(methods).reduce((sum, n) => sum + n, 0)
    for (const [, method, status] of data.errors ?? []) {
      if (!unknown || !method || status !== code) continue
      methods[method] = (methods[method] || 0) + 1
      unknown--
    }
    if (unknown) methods[''] = unknown
    counts[code] = methods
  }
  for (const { entry, matched } of data.denials ?? []) {
    const code = entry.status ? 'HTTP_' + entry.status : ''
    const method = entry.method || ''
    // A 429/5xx with a denial banner is one failure. Move the matched count
    // to the more specific reason without changing the denominator.
    let remaining = matched
    const methods = counts[code]
    if (remaining && methods) {
      for (const key of new Set([method, '', ...Object.keys(methods)])) {
        if (!methods[key]) continue
        const n = Math.min(remaining, methods[key])
        methods[key] -= n
        remaining -= n
        if (!remaining) break
      }
    }
    let count = entry.count ?? 1
    if (!method && entry.samples) {
      for (const [, sampledMethod] of entry.samples) {
        if (!sampledMethod || !count) continue
        record(entry.target, sampledMethod, code, entry.kind, 1)
        count--
      }
    }
    record(entry.target, method, code, entry.kind, count)
  }
  for (const [code, methods] of Object.entries(counts)) {
    for (const [method, count] of Object.entries(methods)) record(host, method, code, '', count)
  }
}

// Older versions counted network events as failed requests in the same bucket.
// Correct those totals on read without rewriting the stored history.
function withoutNetworkChanges(data) {
  if (!data.failed) return data
  function removeChanges(codes) {
    let removed = 0
    for (const code of changes) {
      removed += codes[code] ?? 0
      delete codes[code]
    }
    return removed
  }
  const codes = { ...data.codes }
  const removed = removeChanges(codes)
  if (!removed) return data
  const types = { ...data.types }
  const byType = { ...data.byType }
  for (const [kind, counts] of Object.entries(byType)) {
    byType[kind] = { ...counts }
    const n = removeChanges(byType[kind])
    const [total, failed] = types[kind]
    types[kind] = [total - n, failed - n]
  }
  return { ...data, total: data.total - removed, failed: data.failed - removed, codes, types, byType }
}

export function summarize(blocks, now, hours, filter = 'Все', domain = '', scope = {}) {
  const size = hours === 24 ? 4 * STEP : hours === 168 ? 24 * 4 * STEP : STEP
  const length = (hours * 3600000) / size
  const end =
    Math.floor((now - new Date(now).getTimezoneOffset() * 60000) / size) * size +
    new Date(now).getTimezoneOffset() * 60000 +
    size
  const start = end - length * size
  const points = Array.from({ length }, (_, i) => ({ time: start + i * size, total: 0, failed: 0 }))
  const rows = new Map()
  const source = filter === 'Все' ? withAccess(blocks, scope.access) : blocks
  for (const [key, block] of Object.entries(source)) {
    const context = contextOf(key)
    if (!context || !inScope(context, scope)) continue
    const { time, network, variant } = context
    if (!(time >= start && time < end)) continue
    const point = points[Math.floor((time - start) / size)]
    for (const [label, stored] of Object.entries(block)) {
      const [host, site = host] = label.slice(1).split('|')
      const name = domain ? host : group(site)
      if (domain && group(site) !== domain) continue
      const data = withoutNetworkChanges(stored)
      const [n, f] = filter === 'Все' ? [data.total, data.failed] : (data.types[filter] ?? [0, 0])
      if (!n) continue
      point.total += n
      point.failed += f
      if (!rows.has(name))
        rows.set(name, {
          name,
          total: 0,
          failed: 0,
          last: 0,
          codes: {},
          types: {},
          hosts: new Set(),
          comparisons: new Map(),
          failures: new Map(),
          denied: 0,
        })
      const row = rows.get(name)
      row.total += n
      row.failed += f
      row.hosts.add(host)
      const id = network + ':' + variant
      const pair = row.comparisons.get(id) ?? { network, variant, total: 0, failed: 0 }
      pair.total += n
      pair.failed += f
      row.comparisons.set(id, pair)
      if (filter === 'Все') {
        row.denied += data.denied || 0
        if (f) collectFailures(row.failures, host, data)
      }
      if (!f) continue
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
  for (const row of rows.values()) {
    row.failures = [...row.failures.values()].sort(
      (a, b) =>
        b.count - a.count ||
        a.host.localeCompare(b.host) ||
        a.code.localeCompare(b.code) ||
        a.method.localeCompare(b.method) ||
        a.reason.localeCompare(b.reason),
    )
  }
  return {
    points,
    start,
    end,
    size,
    total: points.reduce((s, p) => s + p.total, 0),
    failed: points.reduce((s, p) => s + p.failed, 0),
    rows: [...rows.values()]
      .filter((r) => r.failed > 0)
      .sort(
        (a, b) => b.failed - a.failed || b.last - a.last || b.total - a.total || a.name.localeCompare(b.name),
      ),
  }
}
