import { apply, empty, record, sample, suspects } from './monitor.mjs'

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
  if (Array.isArray(monitor.recent)) {
    // Commit the marker with the counts so a session write retry cannot double them.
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

async function journalSnapshot() {
  return (await local.get('journal')).journal ?? {}
}

// Import available 1.0 data even before the first request or popup.
enqueue(read)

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
      await session.set({ monitor })
      if (episode) {
        const journal = await journalSnapshot()
        record(journal, episode)
        await local.set({ journal })
      }
    })
  }, filter)
}

chrome.runtime.onMessage.addListener((command, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !['list', 'clear'].includes(command)) return
  enqueue(async () => {
    if (command === 'clear') {
      await session.remove('monitor')
      await local.remove(['journal', 'importedV1'])
      return []
    }
    await read()
    return suspects(await journalSnapshot())
  }).then(reply, () => reply(null))
  return true
})
