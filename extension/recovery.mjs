import { candidatesFor } from './monitor.mjs'

// DNR rules are intentionally limited to one named video edge in one tab.
export const edge = /^rr?\d+---sn-[a-z0-9-]+\.(?:googlevideo|c\.youtube)\.com$/
export function pickEdge(monitor, stall, excluded) {
  const hosts = new Set(
    candidatesFor(monitor, stall)
      .filter((r) => r.reason || (!r.responded && r.end == null))
      .map((r) => r.host),
  )
  if (hosts.size !== 1) return
  const [host] = hosts
  if (edge.test(host) && !excluded.includes(host)) return host
}

export function rule(tab, host) {
  if (!Number.isInteger(tab) || tab < 1 || !edge.test(host)) throw Error('Invalid edge')
  return {
    id: tab,
    priority: 1,
    action: { type: 'block' },
    condition: {
      tabIds: [tab],
      initiatorDomains: ['youtube.com'],
      urlFilter: '|https://' + host + '/videoplayback^',
      resourceTypes: ['media', 'xmlhttprequest'],
    },
  }
}

export function watch(url) {
  try {
    const u = new URL(url)
    const id = u.searchParams.get('v')
    if (u.origin === 'https://www.youtube.com' && u.pathname === '/watch' && /^[\w-]{11}$/.test(id ?? ''))
      return id
  } catch {}
}

export async function probe(host) {
  if (!edge.test(host) && host !== 'www.youtube.com') throw Error('Invalid host')
  const start = Date.now()
  try {
    const res = await fetch('https://' + host + '/generate_204', {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(6000),
    })
    await res.body?.cancel()
    return 'HTTP ' + res.status + ' · ' + (Date.now() - start) + ' мс'
  } catch (e) {
    return e.name === 'TimeoutError' ? 'Таймаут' : 'Нет ответа'
  }
}

export function combine(journal, imported) {
  for (const [host, old] of Object.entries(imported)) {
    const row = (journal[host] ??= { network: 0, server: 0, slow: 0 })
    for (const field of ['network', 'server', 'slow', 'buffering'])
      row[field] = (row[field] ?? 0) + (old[field] ?? 0)
    row.lastAt = Math.max(row.lastAt ?? 0, old.lastAt ?? 0)
  }
  return journal
}

export function report(rows, active, week) {
  const time = (t) => (t ? new Date(t).toLocaleString('ru-RU') : '—')
  return [
    'YouTube · ' + time(Date.now()),
    [active.version && 'V2DPI ' + active.version, active.profile].filter(Boolean).join(' · '),
    ...rows.map((r) => {
      const stats = week.find((x) => x.name === r.host)
      return [
        '\n' + r.host,
        'Последний сбой · ' + time(r.lastAt) + (r.context ? ' · ' + r.context : ''),
        'Сеть ' +
          r.network +
          ' · HTTP 5xx ' +
          r.server +
          ' · Медленно ' +
          r.slow +
          ' · Буферизация ' +
          (r.buffering ?? 0),
        stats &&
          'Медиа за 7 дней · сбоев ' +
            stats.failed +
            ' из ' +
            stats.total +
            ' · ' +
            Object.entries(stats.codes)
              .map(([k, n]) => k + ' ×' + n)
              .join(', '),
        r.check &&
          'Проверка ' + time(r.check.at) + ' · ' + r.check.result + ' · youtube.com ' + r.check.control,
        r.retry && 'Повтор с пропуском узла · ' + r.retry.status + ' · ' + time(r.retry.at),
        active.excluded.includes(r.host) && 'Сейчас исключён в V2DPI',
      ]
        .filter(Boolean)
        .join('\n')
    }),
  ]
    .filter(Boolean)
    .join('\n')
}
