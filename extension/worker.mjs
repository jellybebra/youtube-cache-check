import { apply, buffering, empty, expire, record, sample, SLOW_MS, suspects } from './monitor.mjs'

// A single writer orders lifecycle events, snapshots and clears across tabs.
let tail = Promise.resolve()
function enqueue(operation) {
  const result = tail.then(operation)
  tail = result.catch(() => console.warn('Ошибка локального хранилища CDN'))
  return result
}

const { session, local } = chrome.storage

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
  const starts = monitor.pending.filter(item => !item.responded && item.reason !== 'slow')
    .map(item => item.start)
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
  const monitor = await read()
  const episodes = expire(monitor, Date.now())
  if (episodes.length) await save(monitor, episodes)
  else schedule(monitor)
}

// Restore deadlines if Chrome stopped the service worker.
enqueue(checkPending)

const filter = {
  urls: ['https://*.googlevideo.com/videoplayback*'],
  types: ['media', 'xmlhttprequest']
}
for (const [name, stage] of Object.entries({
  onBeforeRequest: 'start',
  onResponseStarted: 'response',
  onBeforeRedirect: 'redirect',
  onCompleted: 'done',
  onErrorOccurred: 'error'
})) {
  chrome.webRequest[name].addListener(details => {
    const event = sample(stage, details)
    if (!event) return
    enqueue(async () => {
      const monitor = await read()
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
      const episode = buffering(monitor, {
        tab, frame: sender.frameId, document: sender.documentId, start, time
      })
      if (episode) await save(monitor, [episode])
    }).then(() => reply(true), () => reply(false))
    return true
  }
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''))) return
  if (!['list', 'clear'].includes(command)) return
  enqueue(async () => {
    if (command === 'clear') {
      clearTimeout(timer)
      await session.set({ monitor: { ...empty(), clearedAt: Date.now() } })
      await local.remove(['journal', 'importedV1', 'unknown'])
      return { rows: [], unknown: 0 }
    }
    await checkPending()
    const { journal = {}, unknown = 0 } = await local.get(['journal', 'unknown'])
    return { rows: suspects(journal), unknown }
  }).then(reply, () => reply(null))
  return true
})
