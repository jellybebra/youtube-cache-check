import { policy, observe, recent, update, expectedProbe } from './switches.mjs'
import { createSync } from './sync.mjs'
import { wireAccess, loadAccess, flushAccess, updateAccess, clearAccess } from './access-worker.mjs'
import { geminiUrls, nearby, sampleGoogle, validNotice } from './gemini.mjs'
import { pickEdge, edge, combine, probe } from './recovery.mjs'
import { wire, handle, offer, stopAll, recover } from './attempts.mjs'
import { add, bucket, classify, origins, parseArchive, parseCDN, WEEK } from './journal.mjs'
import { apply, buffering, empty, expire, record, sample, SLOW_MS, suspects } from './monitor.mjs'

// A single writer orders lifecycle events, snapshots and clears across tabs.
let tail = Promise.resolve()
function enqueue(operation) {
  const result = tail.then(operation)
  tail = result.catch(() => console.warn('Ошибка локального хранилища CDN'))
  return result
}

const { session, local } = chrome.storage
let paused = false
let profile = '',
  version = '',
  excluded = policy(),
  generation = 0,
  assist = true
wire(enqueue)
const sync = createSync(local)
wireAccess(enqueue, sync)
enqueue(async () => {
  const prefs = await local.get(['paused', 'assist'])
  paused = !!prefs.paused
  assist = prefs.assist !== false
  if (paused || !assist) await stopAll()
  else await recover()
  await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  await sync.init()
  await prune()
  await loadAccess()
  await connect()
})

async function read() {
  const monitor = (await session.get('monitor')).monitor ?? empty()
  monitor.evidence ??= []
  if (Array.isArray(monitor.recent)) {
    const { journal = {}, importedV1 } = await local.get(['journal', 'importedV1'])
    if (!importedV1) {
      for (const row of monitor.recent) {
        if (row) record(journal, { host: row.host, reason: row.reason })
      }
      await local.set({ journal, importedV1: true })
    }
    delete monitor.recent
    await session.set({ monitor })
  }
  return monitor
}

let timer
function schedule(monitor) {
  clearTimeout(timer)
  const starts = monitor.pending
    .filter((item) => !item.responded && item.reason !== 'slow')
    .map((item) => item.start)
  if (starts.length) {
    timer = setTimeout(() => enqueue(checkPending), Math.max(0, Math.min(...starts) + SLOW_MS - Date.now()))
  }
}

async function save(monitor, episodes) {
  schedule(monitor)
  await session.set({ monitor })
  if (!episodes.length) return
  const { journal = {}, unknown = 0 } = await local.get(['journal', 'unknown'])
  let missing = unknown
  for (const episode of episodes) {
    if (episode.reason === 'unknown') missing++
    else {
      record(journal, episode)
      const row = journal[episode.host]
      if (row && !profile && !version) delete row.context
      else if (row) row.context = [version && 'V2DPI ' + version, profile].filter(Boolean).join(' · ')
    }
  }
  await local.set({ journal, unknown: missing })
  await sync.append(
    episodes.flatMap((e) => [
      e.previous && sync.row('youtube', e.previous, e.host, e.time, -1),
      sync.row('youtube', e.reason, e.host, e.time),
    ]),
  )
}

async function checkPending() {
  if (paused) return
  const monitor = await read()
  const episodes = expire(monitor, Date.now())
  if (episodes.length) await save(monitor, episodes)
  else schedule(monitor)
}

// Restore deadlines if Chrome stopped the service worker.
enqueue(checkPending)

const filter = {
  urls: ['https://*.googlevideo.com/videoplayback*', 'https://*.c.youtube.com/videoplayback*'],
  types: ['media', 'xmlhttprequest'],
}
for (const [name, stage] of Object.entries({
  onBeforeRequest: 'start',
  onResponseStarted: 'response',
  onBeforeRedirect: 'redirect',
  onCompleted: 'done',
})) {
  chrome.webRequest[name].addListener((details) => {
    const event = sample(stage, details)
    if (event) enqueue(() => media(event))
  }, filter)
}

// Process the media error and the general request in one queue operation so
// a verified skip is never double counted in the overview or sync.
async function media(event) {
  if (paused) return
  const monitor = await read()
  const action = observe(monitor, event, excluded, generation)
  if (action) {
    const { switches = [] } = await local.get('switches')
    await local.set({ switches: update(switches, action, version, Date.now()) })
  }
  const episode = !action?.skip && apply(monitor, event)
  await save(monitor, episode ? [episode] : [])
  return !!action?.skip
}

// Read no request bodies or headers. Status is available before a stream closes.
let googleSamples = []
let googleEnabled = false
let googleTimer
function resetGoogle() {
  clearTimeout(googleTimer)
  googleSamples = []
}
async function googlePermission() {
  googleEnabled = await chrome.permissions.contains({ origins })
  if (!googleEnabled) resetGoogle()
  await updateAccess(!paused && googleEnabled)
}
enqueue(googlePermission)
chrome.permissions.onAdded.addListener(() => enqueue(googlePermission))
chrome.permissions.onRemoved.addListener(() => enqueue(googlePermission))
function googleStatus(d) {
  const item = sampleGoogle(d)
  if (!item) return
  enqueue(async () => {
    if (paused || !googleEnabled) return
    googleSamples = googleSamples.filter((s) => s.time >= item.time - 20000).slice(-127)
    googleSamples.push(item)
    clearTimeout(googleTimer)
    googleTimer = setTimeout(resetGoogle, 21000)
    if (item.generate && /^(HTTP [45]|ERR_)/.test(item.code) && item.code !== 'ERR_ABORTED')
      await googleEvent('geminiTransport', { tab: { id: item.tab }, documentId: item.doc })
  })
}
for (const name of ['onHeadersReceived', 'onErrorOccurred'])
  chrome.webRequest[name].addListener(googleStatus, { urls: geminiUrls, types: ['xmlhttprequest'] })

let previousNotice
async function googleEvent(label, sender) {
  if (paused || !googleEnabled) return
  const time = Date.now()
  const { events = [] } = await local.get('events')
  const last = events.at(-1)
  const merge =
    previousNotice?.doc === sender.documentId && last?.time === previousNotice.time && time - last.time < 2500
  if (merge && (label === 'geminiTransport' || last.label === 'geminiRegion')) label = last.label
  const entry = { time, label, requests: nearby(googleSamples, sender, time) }
  if (merge) events.pop()
  events.push(entry)
  previousNotice = { doc: sender.documentId, time }
  if (!merge || last.label !== label) await sync.append([sync.row('event', label, null, time)])
  await local.set({ events: events.slice(-500) })
}

// Keep storage restricted to trusted contexts. Only the on/off bit is needed in the player.
async function updatePlayerAssist() {
  const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' })
  await Promise.all(tabs.map(tab =>
    chrome.tabs.sendMessage(tab.id, { type: 'assistState', enabled: !paused && assist }, { frameId: 0 })
      .catch(() => {}) // The tab may be navigating or predate this extension.
  ))
}

chrome.runtime.onMessage.addListener((command, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return
  if (command?.type === 'assistState') {
    if (sender.frameId !== 0 || !sender.url?.startsWith('https://www.youtube.com/')) return
    enqueue(() => !paused && assist).then(reply, () => reply(false))
    return true
  }
  if (command?.type === 'gemini') {
    if (!validNotice(sender, command.kind)) return
    enqueue(() => googleEvent(command.kind, sender)).then(
      () => reply(true),
      () => reply(false),
    )
    return true
  }
  if (command?.type === 'access') return
  if (sender.tab && ['retry', 'resume', 'verdict', 'cancelRetry'].includes(command?.type)) {
    enqueue(() => !paused && assist && handle(command, sender, excluded)).then(reply, () => reply(false))
    return true
  }
  if (command?.type === 'buffering' || command?.type === 'hint') {
    const { start, time } = command
    const tab = sender.tab?.id
    if (!(tab >= 0) || !Number.isFinite(start) || !Number.isFinite(time) || time - start < 4000) return
    enqueue(async () => {
      const monitor = await read()
      if (paused) return
      const stall = {
        tab,
        frame: sender.frameId,
        document: sender.documentId,
        start,
        time,
      }
      const episode = command.type === 'buffering' && buffering(monitor, stall)
      if (episode) await save(monitor, [episode])
      if (assist) return offer(sender, pickEdge(monitor, stall, excluded))
    }).then(reply, () => reply(false))
    return true
  }
  if (sender.url?.split('?')[0] !== chrome.runtime.getURL('popup.html')) return
  if (command.type === 'check') {
    // Network probes must not hold up the webRequest event queue.
    const host = command.host
    enqueue(async () => {
      const { journal = {}, previousCDN = {} } = await local.get(['journal', 'previousCDN'])
      const row = combine(journal, previousCDN)[host]
      return !paused && edge.test(host) && !excluded.includes(host) && row?.lastAt
    })
      .then(async (lastAt) => {
        if (!lastAt) return false
        const [result, control] = await Promise.all([probe(host), probe('www.youtube.com')])
        return enqueue(async () => {
          const { journal = {}, previousCDN = {} } = await local.get(['journal', 'previousCDN'])
          if (paused || combine(structuredClone(journal), previousCDN)[host]?.lastAt !== lastAt) return false
          journal[host] ??= { network: 0, server: 0, slow: 0 }
          journal[host].check = { result, control, at: Date.now() }
          await local.set({ journal })
          return true
        })
      })
      .then(reply, () => reply(false))
    return true
  }
  enqueue(async () => {
    await flush()
    await flushAccess()
    switch (command?.type) {
      case 'assist':
        assist = !!command.value
        await local.set({ assist })
        await updatePlayerAssist()
        if (!assist) await stopAll()
        break
      case 'archiveCDN': {
        const {
          journal = {},
          previousCDN = {},
          past = [],
        } = await local.get(['journal', 'previousCDN', 'past'])
        const merged = combine(structuredClone(journal), previousCDN)
        const monitor = await read()
        for (const { host, lastAt } of command.entries) {
          const row = merged[host]
          if (!row || row.lastAt !== lastAt || row.retry?.status === 'Проверяем…') continue
          past.unshift({ ...row, host, archivedAt: Date.now() })
          delete journal[host]
          delete previousCDN[host]
          monitor.pending = monitor.pending.filter((r) => r.host !== host)
          monitor.evidence = monitor.evidence.filter((r) => r.host !== host)
        }
        await local.set({ journal, previousCDN, past: past.slice(0, 1000) })
        await session.set({ monitor })
        break
      }
      case 'clear':
        responses.clear()
        await sync.clear()
        clearAccess()
        resetGoogle()
        await stopAll()
        clearTimeout(timer)
        await session.set({ monitor: { ...empty(), clearedAt: Date.now() } })
        await local.remove(
          (await keys()).filter(
            (k) =>
              /^b\d+$/.test(k) ||
              [
                'journal',
                'unknown',
                'switches',
                'events',
                'access',
                'archive',
                'rows',
                'importedV1',
                'previousCDN',
                'past',
              ].includes(k),
          ),
        )
        break
      case 'pause':
        responses.clear()
        resetGoogle()
        paused = !!command.value
        if (paused) sync.stop()
        await local.set({ paused })
        await updatePlayerAssist()
        await updateAccess(!paused && googleEnabled, true)
        if (paused) await stopAll()
        clearTimeout(timer)
        await session.set({ monitor: { ...empty(), clearedAt: Date.now() } })
        await connect()
        break
      case 'profile':
        await local.set({ trackProfile: !!command.value })
        await connect()
        break
      case 'import':
        await local.set({ archive: parseArchive(command.text) })
        break
      case 'importCDN':
        await local.set({ previousCDN: parseCDN(command.text) })
        break
      case 'list':
        break
      default:
        throw Error('Команда')
    }
    await checkPending()
    const {
      journal = {},
      previousCDN = {},
      past = [],
      switches = [],
      unknown = 0,
      events = [],
      access = [],
      archive = [],
      trackProfile = false,
      rows = [],
      netlogLast,
      netlogFailed,
      ...blocks
    } = await local.get(null)
    combine(journal, previousCDN)
    const decisions = recent(switches, Date.now())
    const visible = new Set(excluded.names)
    for (const host of Object.keys(journal)) if (excluded.includes(host)) visible.add(host)
    for (const { host } of decisions) if (excluded.includes(host)) visible.add(host)
    return {
      paused,
      assist,
      version,
      excluded: [...visible],
      groups: excluded.groups,
      exceptions: excluded.exceptions,
      verified: excluded.verified,
      switches: decisions,
      past: past.map((r) => ({ ...r, total: r.network + r.server + r.slow + (r.buffering ?? 0) })),
      profile,
      connectionError,
      netlog: sync.source && { source: sync.source, last: netlogLast, failed: netlogFailed },
      trackProfile,
      events,
      access,
      archive: archive.length ? archive : legacyRows(rows),
      blocks: Object.fromEntries(Object.entries(blocks).filter(([k]) => /^b\d+$/.test(k))),
      rows: suspects(journal),
      unknown,
      all: await chrome.permissions.contains({ origins }),
    }
  }).then(reply, () => reply(null))
  return true
})

function legacyRows(rows) {
  const groups = new Map()
  for (const { domain: host, day, count, pages, last, code } of rows) {
    if (!groups.has(host)) groups.set(host, { host, count: 0, days: new Set(), pages: 0, last: 0, codes: {} })
    const r = groups.get(host)
    r.days.add(day)
    r.count += count
    r.pages += pages
    r.last = Math.max(r.last, last)
    r.codes[code] = (r.codes[code] ?? 0) + count
  }
  return [...groups.values()].map((r) => ({
    ...r,
    days: r.days.size,
    last: new Date(r.last).toLocaleString('ru-RU'),
  }))
}

const keys = async () => (local.getKeys ? local.getKeys() : Object.keys(await local.get(null)))
async function prune() {
  const expired = (await keys()).filter((k) => /^b\d+$/.test(k) && +k.slice(1) < bucket(Date.now() - WEEK))
  if (expired.length) await local.remove(expired)
  const { events = [], switches = [] } = await local.get(['events', 'switches'])
  const valid = recent(switches, Date.now())
  if (valid.length !== switches.length) await local.set({ switches: valid })
  const kept = events.filter((e) => e.time >= Date.now() - WEEK)
  if (kept.length !== events.length) await local.set({ events: kept })
}

// One write per burst, even when a page opens hundreds of requests.
let pending = [],
  flushTimer
async function flush() {
  clearTimeout(flushTimer)
  flushTimer = null
  if (!pending.length) return
  const batch = pending
  pending = []
  const ids = [...new Set(batch.map((e) => 'b' + bucket(e.time)))]
  const blocks = await local.get(ids)
  for (const event of batch) {
    const key = 'b' + bucket(event.time)
    add((blocks[key] ??= {}), event)
  }
  // Stay below the local quota without requesting unlimited storage.
  if ((await local.getBytesInUse(null)) > 8_000_000) {
    const oldest = (await keys())
      .filter((k) => /^b\d+$/.test(k) && !ids.includes(k))
      .sort()
      .slice(0, 32)
    if (oldest.length) await local.remove(oldest)
  }
  await local.set(blocks)
  await sync.append(batch.map((e) => e.diagnostic))
}
// Only keep the HTTP status until completion. Redirects reuse request IDs.
const responses = new Map()
chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (paused || d.tabId < 0 || d.incognito || d.type === 'main_frame') return
    responses.set(d.requestId, d.statusCode)
    if (responses.size > 2048) responses.delete(responses.keys().next().value)
  },
  { urls: origins },
)
chrome.webRequest.onBeforeRedirect.addListener(
  (d) => {
    responses.delete(d.requestId)
  },
  { urls: origins },
)
function capture(d) {
  const status = responses.get(d.requestId)
  responses.delete(d.requestId)
  const event = classify(d, status)
  const error = d.error && !d.incognito && d.url.includes('/videoplayback') && sample('error', d)
  if (!event && !error) return
  const refusal = !status && ['net::ERR_CONNECTION_RESET', 'net::ERR_NAME_NOT_RESOLVED'].includes(d.error)
  if (refusal && expectedProbe(d, excluded)) return
  if (error && refusal && !new URL(d.url).port) error.refusal = d.error.slice(5)
  enqueue(async () => {
    if (paused) return
    if (error && (await media(error))) return
    if (!event) return
    event.diagnostic = sync.row('network', event.code || 'ok', event.host, event.time)
    pending.push(event)
    flushTimer ??= setTimeout(() => enqueue(flush), 500)
    if (event.change) await marker(event.code)
  })
}
for (const name of ['onCompleted', 'onErrorOccurred'])
  chrome.webRequest[name].addListener(capture, { urls: origins })

async function marker(label) {
  if (paused) return
  const time = Date.now()
  const { events = [] } = await local.get('events')
  if (events.slice(-8).some((e) => e.label === label && e.profile === profile && time - e.time < 10000))
    return
  events.push({ time, label, profile })
  await sync.append([sync.row('event', label, null, time)])
  await local.set({ events: events.slice(-500) })
}
for (const event of ['offline', 'online']) self.addEventListener(event, () => enqueue(() => marker(event)))

let port
let connectionError = ''
async function connect() {
  const enabled = (await local.get('trackProfile')).trackProfile
  if (paused || !enabled || !(await chrome.permissions.contains({ permissions: ['nativeMessaging'] }))) {
    const old = port
    port = null
    old?.disconnect()
    sync.profile()
    profile = ''
    version = ''
    excluded = policy()
    generation = 0
    await session.remove('active')
    return
  }
  if (port) return
  connectionError = ''
  const channel = chrome.runtime.connectNative('local.v2dpi.journal')
  port = channel
  channel.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message
    if (port !== channel) return
    port = null
    sync.profile()
    profile = ''
    version = ''
    excluded = policy()
    generation = 0
    connectionError = reason || 'Нет ответа от помощника'
    session.set({ live: connectionError })
  })
  channel.onMessage.addListener((state) =>
    enqueue(async () => {
      if (port !== channel || paused || typeof state.profile !== 'string') return
      const { active } = await session.get('active')
      sync.profile(state)
      profile = state.profile.slice(0, 120)
      version = typeof state.version === 'string' ? state.version.slice(0, 24) : ''
      excluded = policy(state)
      generation = excluded.verified ? crypto.randomUUID() : 0
      if (!active || active.profile !== profile || active.generation !== state.generation)
        await marker(active?.profile === profile ? 'reconnect' : 'profile')
      await session.set({ active: { profile, generation: state.generation }, live: profile })
    }),
  )
}
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === 'netlog')
    enqueue(async () => {
      if (paused || !sync.source) return
      await flush()
      await flushAccess()
      await sync.seal()
      // Never hold the journal writer while waiting for the server.
      void sync.send().catch(() => console.warn('Ошибка очереди синхронизации'))
    })
  if (name === 'maintenance')
    enqueue(async () => {
      await prune()
      await flushAccess()
      await loadAccess()
      await connect()
    })
})
chrome.alarms.get('maintenance').then((alarm) => {
  if (!alarm) chrome.alarms.create('maintenance', { periodInMinutes: 30 })
})
chrome.permissions.onRemoved.addListener(() => enqueue(connect))
