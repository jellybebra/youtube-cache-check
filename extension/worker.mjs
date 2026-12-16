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
let profile = ''
enqueue(async () => {
  paused = !!(await local.get('paused')).paused
  await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  await prune()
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
    else record(journal, episode)
  }
  await local.set({ journal, unknown: missing })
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
  urls: ['https://*.googlevideo.com/videoplayback*'],
  types: ['media', 'xmlhttprequest'],
}
for (const [name, stage] of Object.entries({
  onBeforeRequest: 'start',
  onResponseStarted: 'response',
  onBeforeRedirect: 'redirect',
  onCompleted: 'done',
  onErrorOccurred: 'error',
})) {
  chrome.webRequest[name].addListener((details) => {
    const event = sample(stage, details)
    if (!event) return
    enqueue(async () => {
      const monitor = await read()
      if (paused) return
      const episode = apply(monitor, event)
      await save(monitor, episode ? [episode] : [])
    })
  }, filter)
}

chrome.runtime.onMessage.addListener((command, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return
  if (command?.type === 'buffering') {
    const { start, time } = command
    const tab = sender.tab?.id
    if (!(tab >= 0) || !Number.isFinite(start) || !Number.isFinite(time) || time - start < 4000) return
    enqueue(async () => {
      const monitor = await read()
      if (paused) return
      const episode = buffering(monitor, {
        tab,
        frame: sender.frameId,
        document: sender.documentId,
        start,
        time,
      })
      if (episode) await save(monitor, [episode])
    }).then(
      () => reply(true),
      () => reply(false),
    )
    return true
  }
  if (sender.url?.split('?')[0] !== chrome.runtime.getURL('popup.html')) return
  enqueue(async () => {
    await flush()
    switch (command?.type) {
      case 'clear':
        clearTimeout(timer)
        await session.set({ monitor: { ...empty(), clearedAt: Date.now() } })
        await local.remove(
          (await keys()).filter(
            (k) =>
              /^b\d+$/.test(k) ||
              ['journal', 'unknown', 'events', 'archive', 'rows', 'importedV1', 'previousCDN'].includes(k),
          ),
        )
        break
      case 'pause':
        paused = !!command.value
        await local.set({ paused })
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
      unknown = 0,
      events = [],
      archive = [],
      trackProfile = false,
      rows = [],
      ...blocks
    } = await local.get(null)
    for (const [host, old] of Object.entries(previousCDN)) {
      const row = (journal[host] ??= { network: 0, server: 0, slow: 0 })
      for (const field of ['network', 'server', 'slow', 'buffering'])
        row[field] = (row[field] ?? 0) + old[field]
      row.lastAt = Math.max(row.lastAt ?? 0, old.lastAt)
    }
    return {
      paused,
      profile,
      connectionError,
      trackProfile,
      events,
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
  const { events = [] } = await local.get('events')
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
}
function capture(d) {
  const event = classify(d)
  if (!event) return
  enqueue(async () => {
    if (paused) return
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
    profile = ''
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
    profile = ''
    connectionError = reason || 'Нет ответа от помощника'
    session.set({live:connectionError})
  })
  channel.onMessage.addListener((state) =>
    enqueue(async () => {
      if (port !== channel || paused || typeof state.profile !== 'string') return
      const { active } = await session.get('active')
      profile = state.profile.slice(0, 120)
      if (!active || active.profile !== profile || active.generation !== state.generation)
        await marker(active?.profile === profile ? 'reconnect' : 'profile')
      await session.set({ active: { profile, generation: state.generation }, live: profile })
    }),
  )
}
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === 'maintenance')
    enqueue(async () => {
      await prune()
      await connect()
    })
})
chrome.alarms.get('maintenance').then((alarm) => {
  if (!alarm) chrome.alarms.create('maintenance', { periodInMinutes: 30 })
})
chrome.permissions.onRemoved.addListener(() => enqueue(connect))
