const cdn = /^(?:(?:[a-z0-9-]+\.)*googlevideo|rr?\d+---sn-[a-z0-9-]+\.c\.youtube)\.com$/
export const SLOW_MS = 3000
const network = new Set([
  'ERR_TIMED_OUT', 'ERR_CONNECTION_TIMED_OUT', 'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_ABORTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_ADDRESS_UNREACHABLE',
  'ERR_HTTP2_PROTOCOL_ERROR', 'ERR_QUIC_PROTOCOL_ERROR', 'ERR_CONTENT_LENGTH_MISMATCH',
  'ERR_QUIC_HANDSHAKE_FAILED', 'ERR_EMPTY_RESPONSE',
  'ERR_INCOMPLETE_CHUNKED_ENCODING', 'ERR_SSL_PROTOCOL_ERROR'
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
      !/^\/videoplayback(?:\/|$)/.test(url.pathname)) return
  return {
    stage, id: d.requestId, host: url.hostname, time: d.timeStamp,
    tab: d.tabId, frame: d.frameId ?? 0, document: d.documentId,
    status: d.statusCode, cached: d.fromCache, network: network.has(d.error),
    aborted: d.error === 'net::ERR_ABORTED'
  }
}

export function empty() {
  return { pending: [], evidence: [] }
}

// A later, more specific result replaces the provisional label on the same request.
function classify(item, reason, time) {
  const previous = item.reason
  if (previous === reason || previous === 'network' || previous === 'server' ||
      (previous && reason === 'buffering')) return
  item.reason = reason
  return { host: item.host, reason, previous, time }
}

export function expire(monitor, time) {
  const episodes = []
  for (const item of monitor.pending) {
    if (!item.responded && time - item.start >= SLOW_MS) {
      const episode = classify(item, 'slow', time)
      if (episode) episodes.push(episode)
    }
  }
  return episodes
}

export function apply(state, event) {
  const { pending } = state
  const { stage, id, host, time, status, tab, frame, document } = event
  const index = pending.findIndex(item => item.id === id)
  const item = index < 0 ? null : pending.splice(index, 1)[0]
  if (stage === 'start') {
    state.evidence = state.evidence.filter(item => time - item.end < 15000)
    const request = { id, host, tab, frame, document, start: time }
    if (event.generation) request.generation = event.generation
    pending.push(request)
    if (pending.length > 128) pending.shift()
    return
  }
  if (!item || item.host !== host || event.cached || stage === 'redirect') return
  const code = status || item.status
  if (code >= 400 && code < 500) return
  const slow = !item.responded && time - item.start >= SLOW_MS
  if (stage === 'response') {
    item.status = status
    item.responded = true
    pending.push(item)
  }
  let episode
  if (code >= 500 && code < 600) episode = classify(item, 'server', time)
  else if (stage === 'error' && event.network) episode = classify(item, 'network', time)
  else if (slow && (event.aborted || (code >= 200 && code < 300 && stage !== 'error'))) {
    episode = classify(item, 'slow', time)
  }
  // The player can cancel the old CDN request before it reports a stall.
  const longBody = stage === 'done' && code >= 200 && code < 300 && time - item.start >= SLOW_MS
  if (stage !== 'response' && (item.reason || event.aborted || longBody)) {
    state.evidence.push({ ...item, end: time })
    if (state.evidence.length > 128) state.evidence.shift()
  }
  return episode
}

export function candidatesFor(state, { tab, frame, document, start, time }) {
  if (start < state.clearedAt) return []
  const candidates = [...state.evidence, ...state.pending].filter(item =>
    item.tab === tab && item.frame === frame &&
    (!document || !item.document || item.document === document) &&
    item.start <= time && (item.end == null || item.end >= start - (item.reason || !item.responded ? 1000 : 0)))
  // Prefer requests covering the onset of the stall over later retries.
  const atStart = candidates.filter(item => item.start <= start)
  return atStart.length ? atStart : candidates
}

export function buffering(state, stall) {
  const {start,time} = stall
  if (start < state.clearedAt) return
  const relevant = candidatesFor(state, stall)
  if (relevant.some(item => item.reason)) return
  const first = relevant.sort((a, b) => a.start - b.start)[0]
  if (!first) return { reason: 'unknown', time }
  return classify(first, 'buffering', time)
}

export function record(journal, { host, reason, previous, time }) {
  if (typeof host !== 'string' || !cdn.test(host) ||
      !['network', 'server', 'slow', 'buffering'].includes(reason)) return
  const row = journal[host] ??= { network: 0, server: 0, slow: 0, lastAt: null }
  if (previous && row[previous] > 0) row[previous]--
  row[reason] = (row[reason] ?? 0) + 1
  if (Number.isFinite(time)) row.lastAt = Math.max(row.lastAt ?? time, time)
}

export function suspects(journal) {
  return Object.entries(journal)
    .map(([host, counts]) => ({
      host, ...counts, total: counts.network + counts.server + counts.slow + (counts.buffering ?? 0)
    }))
    .filter(row => row.total)
    .sort((a, b) => b.total - a.total || b.lastAt - a.lastAt || a.host.localeCompare(b.host))
}
