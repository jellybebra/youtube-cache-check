import { rule, watch } from './recovery.mjs'

const { session, local } = chrome.storage
const prefix = 'retry:'
const key = (tab) => prefix + tab
const dnr = chrome.declarativeNetRequest
const lookup = async (tab) => (await session.get(key(tab)))[key(tab)]
async function fingerprint(url) {
  const id = watch(url)
  if (id)
    return Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))),
    ).join('-')
}

async function log(host, status) {
  const { journal = {} } = await local.get('journal')
  if (!journal[host]) return
  journal[host].retry = { status, at: Date.now() }
  await local.set({ journal })
}

export async function finish(tab, status = 'Не подтверждено') {
  const a = await lookup(tab)
  if (!a) return
  await dnr.updateSessionRules({ removeRuleIds: [tab] })
  await session.remove(key(tab))
  await chrome.alarms.clear(key(tab))
  await log(a.host, status)
}

export async function stopAll() {
  const ids = (await dnr.getSessionRules()).map((r) => r.id)
  if (ids.length) await dnr.updateSessionRules({ removeRuleIds: ids })
  for (const name of Object.keys(await session.get(null))) {
    if (name.startsWith('offer:')) await session.remove(name)
    if (name.startsWith(prefix)) await finish(Number(name.slice(prefix.length)))
  }
}

export function wire(enqueue) {
  chrome.tabs.onRemoved.addListener((tab) =>
    enqueue(async () => {
      await session.remove('offer:' + tab)
      await finish(tab)
    }),
  )
  chrome.tabs.onUpdated.addListener((tab, changes) => {
    if (!changes.url && changes.status !== 'loading') return
    enqueue(async () => {
      const a = await lookup(tab)
      if (!a) return
      const url = changes.url ?? (await chrome.tabs.get(tab)).url
      if ((await fingerprint(url)) !== a.video) await finish(tab)
    })
  })
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name.startsWith(prefix)) enqueue(() => finish(Number(name.slice(prefix.length))))
  })
}

export async function offer(sender, host) {
  const tab = sender.tab.id
  if (sender.frameId !== 0 || !watch(sender.url)) return
  if (!host || (await lookup(tab))) return {reloadOnly: true}
  const ticket = crypto.randomUUID()
  await session.set({ ['offer:' + tab]: { host, ticket, doc: sender.documentId, until: Date.now() + 60000 } })
  return { ticket, host }
}

export async function handle(cmd, sender, excluded) {
  const tab = sender.tab.id
  const doc = sender.documentId
  const a = await lookup(tab)
  const video = await fingerprint(sender.url)
  if (sender.frameId !== 0 || !video || !doc) return
  if (cmd.type === 'retry') {
    const name = 'offer:' + tab
    const item = (await session.get(name))[name]
    if (
      a ||
      !item ||
      item.ticket !== cmd.ticket ||
      item.doc !== doc ||
      item.until < Date.now() ||
      excluded.includes(item.host) ||
      !Number.isInteger(cmd.position) ||
      cmd.position < 0 ||
      cmd.position > 86400 ||
      !sender.tab.active
    )
      return
    const { host } = item
    const until = Date.now() + 45000
    await session.remove(name)
    await session.set({ [key(tab)]: { video, host, until, position: cmd.position, from: doc } })
    try {
      await chrome.alarms.create(key(tab), { when: until })
      await dnr.updateSessionRules({ removeRuleIds: [tab], addRules: [rule(tab, host)] })
      await log(host, 'Проверяем…')
      return true
    } catch {
      await finish(tab, 'Не удалось запустить')
      return false
    }
  }
  if (!a || a.video !== video) return
  if (cmd.type === 'cancelRetry' && doc === a.from) return finish(tab)
  if (cmd.type === 'resume' && doc !== a.from && Date.now() < a.until) {
    await session.set({ [key(tab)]: { ...a, doc } })
    return { position: a.position, until: a.until }
  }
  if (cmd.type === 'verdict' && a.doc === doc) {
    await finish(tab, cmd.success && Date.now() < a.until ? 'Видео продолжилось' : 'Не подтверждено')
  }
}

// Chrome drops session rules and session storage on restart. Don't leave a stale pending badge.
export async function recover() {
  const snapshot = await session.get(null)
  const pending = new Set()
  for (const [k, item] of Object.entries(snapshot)) {
    if (!k.startsWith(prefix)) continue
    if (item.until <= Date.now()) await finish(Number(k.slice(prefix.length)))
    else pending.add(item.host)
  }
  const { journal = {} } = await local.get('journal')
  for (const [host, row] of Object.entries(journal))
    if (row.retry?.status === 'Проверяем…' && !pending.has(host)) await log(host, 'Не подтверждено')
}
