import { blocked, ignoredRequest } from './traffic.mjs'

const origin = 'https://gemini.google.com'
const domains = new Set([
  'gemini.google.com',
  'geminiweb-pa.clients.google.com',
  'geminiweb-pa.clients6.google.com',
  'signaler-pa.clients6.google.com',
  'waa-pa.clients6.google.com',
  'gemini.gstatic.com',
  'lh3.googleusercontent.com',
  'work.fife.usercontent.google.com',
  'lh3.google.com',
])
export const geminiUrls = [...domains].map((host) => 'https://' + host + '/*')
const kinds = new Set(['geminiRegion', 'gemini1060', 'geminiError'])
export function validNotice(sender, kind) {
  return (
    sender.origin === origin &&
    sender.tab?.id >= 0 &&
    !sender.tab.incognito &&
    sender.frameId === 0 &&
    !!sender.documentId &&
    kinds.has(kind)
  )
}
export function sampleGoogle(d) {
  if (d.initiator !== origin || d.incognito || d.tabId < 0 || d.frameId !== 0 || !d.documentId || d.fromCache)
    return
  const url = new URL(d.url)
  if (blocked(d.error) || ignoredRequest(d, url)) return
  const { hostname, pathname, protocol } = url
  if (protocol !== 'https:' || !domains.has(hostname)) return
  const code = d.error
    ? /^net::(ERR_[A-Z0-9_]{1,60})$/.exec(d.error)?.[1]
    : Number.isInteger(d.statusCode) && d.statusCode >= 100 && d.statusCode < 600
      ? 'HTTP ' + d.statusCode
      : null
  if (!code) return
  return {
    tab: d.tabId,
    doc: d.documentId,
    time: d.timeStamp,
    host: hostname,
    code,
    generate: hostname === 'gemini.google.com' && pathname.endsWith('/StreamGenerate'),
  }
}
// Keep request metadata in memory only. Persist a bounded snapshot solely for a notice.
export function nearby(samples, sender, time) {
  const found = new Map()
  for (const { tab, doc, time: at, host, code, generate } of samples) {
    if (sender.tab.id !== tab || sender.documentId !== doc || at < time - 20000 || at > time + 2000) continue
    const key = [host, code, generate].join('|')
    found.set(key, { time: Math.round(at), host, code, generate })
  }
  return [...found.values()]
    .sort(
      (a, b) =>
        Number(b.generate) - Number(a.generate) ||
        Number(/^HTTP [23]/.test(a.code)) - Number(/^HTTP [23]/.test(b.code)) ||
        b.time - a.time,
    )
    .slice(0, 12)
}
