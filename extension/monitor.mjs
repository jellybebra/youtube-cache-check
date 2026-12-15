const cdn = /^(?:[a-z0-9-]+\.)*googlevideo\.com$/
export const SLOW_MS = 3000
const network = new Set([
  'ERR_TIMED_OUT', 'ERR_CONNECTION_TIMED_OUT', 'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_ABORTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_ADDRESS_UNREACHABLE',
  'ERR_HTTP2_PROTOCOL_ERROR', 'ERR_QUIC_PROTOCOL_ERROR', 'ERR_CONTENT_LENGTH_MISMATCH'
].map(code => 'net::' + code))

// Strip the URL before queuing any asynchronous work.
export function sample(stage, d) {
  if (!(d.tabId >= 0) || !['GET', 'POST'].includes(d.method) ||
      !['media', 'xmlhttprequest'].includes(d.type)) return
  let url, origin
  try {
    url = new URL(d.url)
    origin = new URL(d.initiator)
  } catch { return }
  if (origin.protocol !== 'https:' || !/(^|\.)youtube\.com$/.test(origin.hostname) ||
      url.protocol !== 'https:' || !cdn.test(url.hostname) ||
      url.pathname !== '/videoplayback') return
  return {
    stage, id: d.requestId, host: url.hostname, time: d.timeStamp,
    status: d.statusCode, cached: d.fromCache, network: network.has(d.error)
  }
}

export function empty() {
  return { pending: [] }
}

export function apply(state, event) {
  const { pending } = state
  const { stage, id, host, time, status } = event
  const index = pending.findIndex(item => item.id === id)
  const item = index < 0 ? null : pending.splice(index, 1)[0]
  if (stage === 'start') {
    pending.push({ id, host, start: time })
    if (pending.length > 128) pending.shift()
    return
  }
  if (!item || item.host !== host || event.cached || stage === 'redirect') return
  if (stage === 'response') {
    item.status = status
    item.slow = time - item.start >= SLOW_MS
    pending.push(item)
    return
  }
  // One terminal outcome per request. Never count an aborted slow transfer.
  const code = status || item.status
  let reason
  if (code >= 400 && code < 500) return
  if (stage === 'error') {
    if (!event.network) return
    reason = 'network'
  } else if (code >= 500 && code < 600) {
    reason = 'server'
  } else if (stage === 'done' && code >= 200 && code < 300 && item.slow) {
    reason = 'slow'
  } else return
  return { host, reason, time }
}

export function record(journal, { host, reason, time }) {
  if (typeof host !== 'string' || !cdn.test(host) ||
      !['network', 'server', 'slow'].includes(reason)) return
  const row = journal[host] ??= { network: 0, server: 0, slow: 0, lastAt: null }
  row[reason]++
  if (Number.isFinite(time)) row.lastAt = Math.max(row.lastAt ?? time, time)
}

export function suspects(journal) {
  const failures = row => row.network + row.server
  return Object.entries(journal)
    .map(([host, counts]) => ({ host, ...counts }))
    .filter(row => failures(row) >= 2 || row.slow >= 3)
    .sort((a, b) => failures(b) - failures(a) || b.slow - a.slow || a.host.localeCompare(b.host))
}
