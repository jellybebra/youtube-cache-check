import { opaque } from './context.mjs'
import { group } from './journal.mjs'
// No archive reads or backfill. Only the worker can open the private configuration.
const hostPattern = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/
const codes = {
  network: /^(ok|HTTP_(429|5\d\d)|ERR_[A-Z0-9_]{1,80})$/,
  youtube: /^(unknown|slow|buffering|network|server)$/,
  access: /^(page|request)-(cloudflare|cf1020|cf1009|region|denied|auth|legal)-\d{1,3}$/,
  event:
    /^(online|offline|profile|reconnect|geminiRegion|gemini1060|geminiError|geminiTransport|ERR_NETWORK_CHANGED|ERR_NETWORK_IO_SUSPENDED|ERR_INTERNET_DISCONNECTED|heartbeat)$/,
}
const mode = /^(custom-[a-f0-9]{12}|builtin-(zapret|vless|warp|other)-(zapret|vless|warp|other)|unknown)$/
export function context(state) {
  if (state?.profile === 'V2DPI выключен' && !state.generation) return { state: 'off' }
  if (!state?.generation) return { state: 'unknown' }
  return { state: 'on', profile: mode.test(state.tag) ? state.tag : 'unknown' }
}

export function project(kind, code, host, time, count, device) {
  if (!Object.hasOwn(codes, kind) || !codes[kind].test(code) || !Number.isFinite(time) || time <= 0) return
  const row = { kind, code, time: Math.round(time), count }
  if (kind !== 'event' && code !== 'ok' && host?.length <= 253 && hostPattern.test(host)) row.host = host
  if (device) {
    row.state = ['on', 'off'].includes(device.state) ? device.state : 'unknown'
    if (row.state === 'on') row.profile = mode.test(device.profile) ? device.profile : 'unknown'
  }
  return row
}

export function settings({ origin, source, token }) {
  const url = new URL(origin)
  if (
    url.origin !== origin ||
    (url.protocol !== 'https:' && !(url.hostname === '127.0.0.1' && url.protocol === 'http:')) ||
    !['pc-cudy', 'mac-v2dpi'].includes(source) ||
    !/^[a-zA-Z0-9_-]{32,128}$/.test(token)
  )
    throw Error('Bad sync settings')
  return { origin, source, token }
}

function open(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      for (const key of ['active', 'queue']) request.result.createObjectStore(key, { autoIncrement: true })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transaction(db, stores, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    run(...stores.map((key) => tx.objectStore(key)))
  })
}

// Aggregate each host/error in its original five-minute interval. Negative corrections
// stay separate, including a slow response later classified as a server error.
export function aggregate(rows) {
  const groups = new Map()
  for (const row of rows) {
    const key = [
      Math.floor(row.time / 300000),
      row.kind,
      row.code,
      row.host,
      row.state,
      row.profile,
      row.network,
      row.variant,
      row.service,
    ].join('|')
    const old = groups.get(key)
    if (row.count < 0) groups.set(Symbol(), row)
    else if (!old) groups.set(key, { ...row })
    else {
      old.count += row.count
      old.time = Math.max(row.time, old.time)
    }
  }
  return [...groups.values()]
}

export function createSync(local, current = () => ({})) {
  let db,
    config,
    active,
    controller,
    revision = 0
  let device = context()
  async function init() {
    try {
      const response = await fetch(chrome.runtime.getURL('netlog.local.json'))
      if (!response.ok) return
      const next = settings(await response.json())
      db = await open('netlog:' + next.source + ':' + next.origin)
      config = next
      const alarm = await chrome.alarms.get('netlog')
      if (!alarm || alarm.periodInMinutes !== 5) await chrome.alarms.create('netlog', { periodInMinutes: 5 })
    } catch {
      /* No local configuration on ordinary installations. */
    }
  }
  function row(kind, code, host, time, count = 1, scope = current()) {
    if (!config) return
    const result = project(kind, code, host, time, count, config.source === 'mac-v2dpi' ? device : null)
    if (!result) return
    if (opaque(scope.network)) result.network = scope.network
    if (opaque(scope.variant)) result.variant = scope.variant
    if (kind === 'network' && group(host) === 'YouTube') result.service = 'youtube'
    return result
  }
  async function append(rows) {
    if (!db) return
    const chunk = aggregate(rows.filter(Boolean))
    if (chunk.length) await transaction(db, ['active'], (store) => store.add(chunk))
  }
  function access(item, count) {
    return row(
      'access',
      [item.scope, item.kind, item.status || 0].join('-'),
      item.target,
      item.time,
      count,
      item,
    )
  }
  async function seal() {
    if (!config) return
    const sent = Date.now()
    await transaction(db, ['active', 'queue'], (store, queue) => {
      const all = store.getAll()
      all.onsuccess = () => {
        const rows = aggregate([...all.result.flat(), row('event', 'heartbeat', null, sent)])
        for (let i = 0; i < rows.length; i += 500)
          queue.add({ id: crypto.randomUUID(), source: config.source, sent, rows: rows.slice(i, i + 500) })
        store.clear()
      }
    })
  }
  async function first() {
    let item
    await transaction(db, ['queue'], (store) => {
      const req = store.openCursor()
      req.onsuccess = () => {
        if (req.result) item = { key: req.result.key, batch: req.result.value }
      }
    })
    return item
  }
  async function drain(epoch) {
    // Leave remaining backlog for the next alarm if the worker has been busy.
    for (let i = 0; i < 60 && epoch === revision; i++) {
      const item = await first()
      if (!item || epoch !== revision) return
      controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15000)
      try {
        const res = await fetch(config.origin + '/api/netlog/v1/batches', {
          method: 'POST',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token },
          body: JSON.stringify(item.batch),
          signal: controller.signal,
        })
        // Older readers reject new fields before insertion. Persist the exact legacy
        // payload before retrying so a lost receipt cannot cause a UUID conflict.
        if (
          res.status === 400 &&
          epoch === revision &&
          item.batch.rows.some((r) => r.network || r.variant || r.service)
        ) {
          for (const r of item.batch.rows) {
            delete r.network
            delete r.variant
            delete r.service
          }
          await transaction(db, ['queue'], (store) => store.put(item.batch, item.key))
          continue
        }
        if (res.status !== 204 || res.headers.get('X-Netlog-Id') !== item.batch.id) throw Error()
        if (epoch !== revision) return
        await transaction(db, ['queue'], (store) => store.delete(item.key))
        await local.set({ netlogLast: Date.now(), netlogFailed: false })
      } catch {
        if (epoch === revision) await local.set({ netlogFailed: true })
        return
      } finally {
        clearTimeout(timer)
      }
    }
  }
  return {
    init,
    row,
    access,
    append,
    seal,
    profile(state) {
      device = context(state)
    },
    get source() {
      return config?.source
    },
    send() {
      if (config && !active)
        active = drain(revision).finally(() => {
          active = null
        })
      return active
    },
    stop() {
      revision++
      controller?.abort()
    },
    async clear() {
      this.stop()
      if (db)
        await transaction(db, ['active', 'queue'], (a, q) => {
          a.clear()
          q.clear()
        })
      await local.remove(['netlogLast', 'netlogFailed'])
    },
  }
}
