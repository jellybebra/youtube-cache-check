import { WEEK } from './journal.mjs'
import { ignoredRequest, localHost } from './traffic.mjs'
export const reasons = {
  cloudflare: 'Блокировка Cloudflare',
  cf1020: 'Cloudflare 1020',
  cf1009: 'Cloudflare 1009',
  region: 'Ограничение по региону',
  denied: 'Доступ запрещён',
  auth: 'Требуется вход',
  legal: 'Ограничение по закону',
}
export function webHost(value) {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !localHost(url.hostname)) return url.hostname
  } catch {}
}
export function denial(d) {
  if (d.tabId < 0 || d.incognito || d.fromCache) return
  const page = d.type === 'main_frame'
  const status = d.statusCode
  if (status !== 403 && status !== 451 && !(page && status === 401)) return
  let url
  try {
    url = new URL(d.url)
  } catch {
    return
  }
  if (!['https:', 'http:'].includes(url.protocol) || ignoredRequest(d, url)) return
  const target = url.hostname
  return {
    time: Math.round(d.timeStamp),
    site: page ? target : webHost(d.initiator) || target,
    target,
    scope: page ? 'page' : 'request',
    status,
    kind: status === 401 ? 'auth' : status === 451 ? 'legal' : 'denied',
  }
}
export function noticeKind(sender, kind) {
  if (
    !sender.tab ||
    sender.tab.id < 0 ||
    sender.tab.incognito ||
    sender.frameId !== 0 ||
    !['cloudflare', 'cf1020', 'cf1009', 'denied', 'region'].includes(kind)
  )
    return
  return webHost(sender.origin)
}
// Keep one counter per target, reason and 15-minute window. Document identifiers
// never leave the worker. A page response and its error banner are one denial.
export function aggregateAccess(rows, now) {
  const groups = new Map()
  for (const row of rows) {
    if (row.time < now - WEEK) continue
    const key = [
      Math.floor(row.time / 900000),
      row.site,
      row.target,
      row.scope,
      row.method,
      row.status,
      row.kind,
      row.network,
      row.variant,
    ].join('|')
    const old = groups.get(key)
    groups.set(key, {
      ...row,
      time: Math.max(row.time, old?.time || 0),
      count: (old?.count || 0) + (row.count || 1),
    })
  }
  return [...groups.values()].sort((a, b) => a.time - b.time).slice(-1200)
}
export function accessGroups(rows, start, scope, query) {
  const groups = new Map()
  for (const r of rows) {
    if (r.time < start || (scope !== 'all' && r.scope !== scope)) continue
    if (query && !r.site.includes(query) && !r.target.includes(query)) continue
    const g = groups.get(r.site) ?? { site: r.site, last: 0, count: 0, entries: new Map() }
    const k = [r.target, r.scope, r.kind, r.status].join('|')
    const prev = g.entries.get(k)
    g.entries.set(k, { ...r, time: Math.max(prev?.time || 0, r.time), count: r.count + (prev?.count || 0) })
    g.last = Math.max(g.last, r.time)
    g.count += r.count
    groups.set(r.site, g)
  }
  return [...groups.values()]
    .sort((a, b) => b.last - a.last)
    .map((g) => ({ ...g, entries: [...g.entries.values()].sort((a, b) => b.time - a.time) }))
}
