import { edge } from './recovery.mjs'
import { WEEK } from './journal.mjs'

const strings = (list, pattern) =>
  new Set(Array.isArray(list) ? list.filter((s) => typeof s === 'string' && pattern.test(s)) : [])

export function policy(state = {}) {
  const names = strings(state.excluded, edge)
  const groups = strings(state.groups, /^[a-z0-9-]{1,63}$/)
  const allow = strings(state.exceptions, edge)
  const reason = (host) => {
    if (names.has(host)) return 'host'
    const match = /^rr\d+---sn-([a-z0-9-]+)\.googlevideo\.com$/.exec(host)
    if (match && groups.has(match[1]) && !allow.has(host)) return match[1]
  }
  return {
    verified: state.verified === true,
    names: [...names],
    groups: [...groups],
    exceptions: [...allow],
    includes: (host) => !!reason(host),
    reason,
  }
}

export const WINDOW = 12000
export const recent = (rows, now) => rows.filter((r) => r.time >= now - WEEK).slice(0, 200)

// Link only the next successful media response started in this frame after a skip.
// Chrome's request and document IDs are never copied to persistent history.
export function observe(monitor, event, rules, generation) {
  const { stage, id, host, tab, frame, document, time } = event
  const stream = (r) => r.tab === tab && r.frame === frame && r.document === document
  const item = monitor.pending.find((r) => r.id === id && r.host === host && stream(r))
  const waiting = (monitor.waiting ?? []).filter((r) => time - r.time <= WINDOW)
  monitor.waiting = waiting
  if (stage === 'start') {
    if (rules.verified && rules.includes(host) && generation) event.generation = generation
    return
  }
  if (!item || event.cached || item.responded) return
  if (
    stage === 'error' &&
    event.refusal &&
    !item.reason &&
    rules.verified &&
    generation &&
    item.generation === generation &&
    rules.includes(host)
  ) {
    monitor.pending.splice(monitor.pending.indexOf(item), 1)
    const key = crypto.randomUUID()
    if (document) {
      waiting.push({ key, tab, frame, document, time, host, generation })
      if (waiting.length > 128) waiting.shift()
    }
    return { skip: { key, host, time, rule: rules.reason(host), code: event.refusal } }
  }
  if (stage !== 'response' || ![200, 206].includes(event.status) || !document || !edge.test(host)) return
  const keys = new Set(
    waiting
      .filter(
        (r) =>
          stream(r) &&
          r.host !== host &&
          r.generation === generation &&
          r.time <= item.start &&
          time >= item.start,
      )
      .map((r) => r.key),
  )
  if (!keys.size) return
  monitor.waiting = waiting.filter((r) => !keys.has(r.key))
  return { keys, target: host, at: time, status: event.status }
}

export function update(rows, action, version, now) {
  if (action.skip) return recent([{ ...action.skip, version }, ...rows], now)
  return recent(
    rows.map((r) =>
      action.keys.has(r.key)
        ? { ...r, target: action.target, status: action.status, ms: Math.round(action.at - r.time) }
        : r,
    ),
    now,
  )
}

export function result(row, now) {
  if (row.target) return 'HTTP ' + row.status + ' через ' + row.ms + ' мс'
  return now - row.time < WINDOW ? 'Ждём ответ' : 'За 12 с другой ответ не зафиксирован'
}
export function description(r) {
  return r.rule === 'host' ? 'Исключён сервер' : 'Исключена группа ' + r.rule
}

// YouTube may probe the same edge immediately before requesting video.
// A rejected connectivity probe must not count as another media incident.
export function expectedProbe(d, rules) {
  if (!rules.verified || d.method !== 'GET' || !d.initiator) return false
  try {
    const url = new URL(d.url),
      origin = new URL(d.initiator)
    return (
      url.protocol === 'https:' &&
      !url.port &&
      url.pathname === '/generate_204' &&
      origin.protocol === 'https:' &&
      /(^|\.)youtube\.com$/.test(origin.hostname) &&
      rules.includes(url.hostname)
    )
  } catch {
    return false
  }
}
