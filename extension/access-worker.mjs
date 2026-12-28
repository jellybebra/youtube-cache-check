import { aggregateAccess, denial, noticeKind, webHost } from './access.mjs'
import { methodOf, origins } from './journal.mjs'

const pages = new Map()
let enabled = false,
  dirty = false,
  rows = [],
  timer
const id = 'journal-access'
let uploader
let diagnostics = []
export function wireAccess(enqueue, sync, current) {
  uploader = sync
  function record(row, replace) {
    if (!row.network) Object.assign(row, current())
    if (replace) {
      const old = rows.findLast(
        (r) =>
          r.network === replace.network &&
          r.variant === replace.variant &&
          r.site === replace.site &&
          r.scope === replace.scope &&
          r.target === replace.target &&
          r.method === replace.method &&
          r.kind === replace.kind &&
          r.status === replace.status &&
          r.time >= replace.time &&
          Math.floor(r.time / 900000) === Math.floor(replace.time / 900000),
      )
      if (old) {
        diagnostics.push(sync.access(old, -1))
        if (old.count > 1) old.count--
        else rows.splice(rows.indexOf(old), 1)
      }
    }
    diagnostics.push(sync.access(row, 1))
    rows.push(row)
    dirty = true
    timer ??= setTimeout(() => enqueue(flushAccess), 400)
  }
  chrome.webRequest.onHeadersReceived.addListener(
    (d) => {
      const row = denial(d)
      if (d.incognito || d.tabId < 0 || (!row && d.type !== 'main_frame')) return
      const site = webHost(d.url)
      const method = methodOf(d)
      if (row) row.method = method
      enqueue(() => {
        if (!enabled && !row) return
        if (d.type === 'main_frame') {
          pages.set(d.tabId, { site, status: d.statusCode, row, method, id: d.requestId })
          if (pages.size > 400) pages.delete(pages.keys().next().value)
        }
        if (row) record(row)
      })
    },
    { urls: origins },
  )
  chrome.tabs.onRemoved.addListener((tab) => pages.delete(tab))
  chrome.runtime.onMessage.addListener((cmd, sender) => {
    if (sender.id !== chrome.runtime.id || cmd?.type !== 'access') return
    const site = noticeKind(sender, cmd.kind)
    if (!site) return
    enqueue(() => {
      if (!enabled) return
      const tab = sender.tab.id
      const observed = pages.get(tab)
      const page = observed?.site === site ? observed : { site }
      const now = Date.now()
      const prev = page.row
      if (prev && page.doc === sender.documentId && prev.kind === cmd.kind) return
      const time = prev?.time ?? page.completion?.time ?? now
      const row = {
        ...page.completion,
        time,
        noticed: now,
        method: page.method || '',
        site,
        target: site,
        scope: 'page',
        status: page.status || null,
        kind: cmd.kind,
      }
      const enrich = prev && (page.doc === undefined || page.doc === sender.documentId)
      if (enrich) Object.assign(row, { network: prev.network, variant: prev.variant })
      if (enrich && ['cf1009', 'cf1020'].includes(prev.kind)) row.kind = prev.kind
      record(row, enrich ? prev : null)
      pages.set(tab, { ...page, row, doc: sender.documentId })
    })
  })
  // Match a document notice to the completion even if the content script ran first.
  return (tab, id, event) => {
    const page = pages.get(tab)
    if (!page || page.id !== id || page.site !== event.host) return
    const { time, network, variant } = event
    page.completion = { time, network, variant }
    if (page.row && page.row.noticed) {
      const replacement = { ...page.row, ...page.completion }
      record(replacement, page.row)
      page.row = replacement
    }
  }
}
export async function flushAccess() {
  clearTimeout(timer)
  timer = null
  if (!dirty) return
  rows = aggregateAccess(rows, Date.now())
  await chrome.storage.local.set({ access: rows })
  dirty = false
  await uploader.append(diagnostics.splice(0))
}
export function clearAccess() {
  rows = []
  diagnostics = []
  pages.clear()
  dirty = false
  clearTimeout(timer)
  timer = null
}
export async function loadAccess() {
  const { access = [] } = await chrome.storage.local.get('access')
  rows = aggregateAccess(access, Date.now())
  if (rows.length !== access.length) {
    dirty = true
    await flushAccess()
  }
}
export async function updateAccess(allow, refresh = false) {
  const changed = enabled !== allow
  enabled = allow
  if (!allow) pages.clear()
  const api = chrome.scripting
  const registered = (await api.getRegisteredContentScripts({ ids: [id] })).length > 0
  if (!allow && registered) await api.unregisterContentScripts({ ids: [id] })
  if (allow && !registered)
    await api.registerContentScripts([
      {
        id,
        matches: origins,
        js: ['access.js', 'access-start.js'],
        runAt: 'document_idle',
        world: 'ISOLATED',
      },
    ])
  if (!refresh && !changed) return
  if (!refresh && registered === allow) return
  const tabs = await chrome.tabs.query({})
  await Promise.allSettled(
    tabs
      .filter((t) => !t.incognito && !t.discarded && t.id >= 0)
      .map(async (tab) => {
        if (allow && webHost(tab.url)) {
          const files = ['access.js']
          if (new URL(tab.url).origin === 'https://gemini.google.com') files.push('gemini.js')
          await api.executeScript({ target: { tabId: tab.id }, files })
        }
        await chrome.tabs.sendMessage(
          tab.id,
          { type: 'journalAccessEnabled', enabled: allow },
          { frameId: 0 },
        )
      }),
  )
}
