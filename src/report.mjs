import { description, result } from '../extension/switches.mjs'
import { accessGroups, reasons } from '../extension/access.mjs'
import { summarize } from '../extension/journal.mjs'

export const names = {
  geminiRegion: 'Gemini · Ограничение по региону',
  gemini1060: 'Gemini · Ошибка 1060',
  geminiError: 'Gemini · Ошибка сервиса',
  geminiTransport: 'Gemini · Сбой запроса',
  profile: 'Профиль V2DPI',
  reconnect: 'Перезапуск V2DPI',
  online: 'Снова в сети',
  offline: 'Сеть отключена',
  ERR_NETWORK_CHANGED: 'Смена сети',
  ERR_NETWORK_IO_SUSPENDED: 'Приостановка сети',
  ERR_INTERNET_DISCONNECTED: 'Нет подключения',
}

export const scopeName = { page: 'Страница', request: 'Запрос' }

export function accessRows(data) {
  // Chrome may still be serving an older worker after an unpacked update.
  const rows = [...(data.access ?? [])]
  for (const event of data.events) {
    if (event.label !== 'geminiRegion') continue
    if (
      rows.some(
        (r) => r.site === 'gemini.google.com' && r.kind === 'region' && Math.abs(r.time - event.time) < 3000,
      )
    )
      continue
    rows.push({
      site: 'gemini.google.com',
      target: 'gemini.google.com',
      kind: 'region',
      scope: 'page',
      time: event.time,
      count: 1,
    })
  }
  return rows
}

export function accessLines(groups) {
  return groups.flatMap((g) =>
    g.entries.map((r) =>
      [
        new Date(r.time).toLocaleString('ru-RU'),
        g.site,
        r.site !== r.target ? '→ ' + r.target : null,
        scopeName[r.scope],
        reasons[r.kind],
        r.status ? 'HTTP ' + r.status : null,
        '×' + r.count,
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  )
}

const stamp = (time) => (time ? new Date(time).toLocaleString('ru-RU') : '—')
const counts = (map) =>
  Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .map(([code, n]) => code + ' ×' + n)
    .join(', ')
const fields = (...parts) => parts.filter(Boolean).join(' · ')

// Only export built-in route labels. Personal profile names can contain private information.
function profile(value) {
  if (!value) return ''
  return /^(Встроенный · YouTube (и X — (zapret|VLESS|WARP|—)|— (zapret|VLESS|WARP|—), X — (zapret|VLESS|WARP|—))|V2DPI выключен|Профиль неизвестен)$/.test(
    value,
  )
    ? value
    : 'Свой профиль'
}

function incident(row) {
  return fields(
    row.name,
    row.failed + '/' + row.total,
    counts(row.codes),
    counts(row.types),
    stamp(row.last),
    row.site && row.site !== row.name && 'источник ' + row.site,
  )
}

export function switchLine(row, now) {
  return fields(
    stamp(row.time),
    'V2DPI ' + row.version,
    row.host,
    description(row),
    row.code,
    row.target,
    result(row, now),
  )
}

function cache(row, media) {
  const stat = media?.get(row.host)
  return fields(
    row.host,
    row.lastAt && stamp(row.lastAt),
    row.network && 'сеть ×' + row.network,
    row.server && 'HTTP 5xx ×' + row.server,
    row.slow && 'ответ ≥ 3 с ×' + row.slow,
    row.buffering && 'буферизация ×' + row.buffering,
    stat && 'медиа за 7 дней ' + stat.failed + '/' + stat.total,
    row.check &&
      'проверка ' + stamp(row.check.at) + ' · ' + row.check.result + ' · youtube.com ' + row.check.control,
    row.retry && 'повтор ' + stamp(row.retry.at) + ' · ' + row.retry.status,
    row.archivedAt && 'в истории с ' + stamp(row.archivedAt),
  )
}

export function buildReport(data, version, now = Date.now()) {
  const stats = summarize(data.blocks, now, 168)
  const youtube = summarize(data.blocks, now, 168, 'Все', 'YouTube')
  const media = new Map(summarize(data.blocks, now, 168, 'Медиа', 'YouTube').rows.map((r) => [r.name, r]))
  const events = data.events.filter((e) => e.time >= stats.start).reverse()
  const access = accessRows(data)
  const excluded = new Set(data.excluded)
  const current = new Map(data.rows.map((row) => [row.host, row]))
  const lines = [
    'Журнал сети ' + version + ' · ' + stamp(now) + ' · ' + Intl.DateTimeFormat().resolvedOptions().timeZone,
    fields(
      'За 7 дней с ' + stamp(stats.start),
      data.all ? 'Доступ сейчас ко всем сайтам' : 'Доступ сейчас только к YouTube',
      data.paused && 'Сбор на паузе',
    ),
    fields('V2DPI', data.version, profile(data.profile) || 'нет данных о профиле'),
    'Сетевые сбои · ' + stats.failed + ' из ' + stats.total + ' запросов',
    ...stats.points
      .filter((p) => p.total)
      .map((p) => new Date(p.time).toLocaleDateString('ru-RU') + ' · ' + p.failed + '/' + p.total),
  ]
  function section(title, rows) {
    lines.push('', '— ' + title + ' —', ...(rows.length ? rows : ['Нет записей']))
  }
  section('Домены · сбои/запросы · коды · типы · последний сбой', stats.rows.map(incident))
  section('YouTube · по доменам, уже учтено в сводке', youtube.rows.map(incident))
  if (!data.access) lines.push('', 'Сбор отказов недоступен. Перезагрузите расширение в Chrome.')
  for (const [scope, title] of [
    ['page', 'страницы'],
    ['request', 'отдельные запросы'],
  ]) {
    section('Отказы в доступе · ' + title, accessLines(accessGroups(access, stats.start, scope, '')))
  }
  section(
    'События сети, V2DPI и Gemini',
    events.flatMap((e) => [
      fields(stamp(e.time), names[e.label] || 'Событие', profile(e.profile)),
      ...(e.requests || []).map(
        (r) => '  ' + fields(stamp(r.time), r.host, r.generate && 'Генерация', r.code),
      ),
    ]),
  )
  section(
    'YouTube · пропуски по правилам V2DPI за 7 дней, до 200 записей',
    (data.switches ?? []).filter((r) => r.time >= stats.start).map((r) => switchLine(r, now)),
  )
  if (data.groups?.length) {
    lines.push('Группы · ' + data.groups.join(', '))
    if (data.exceptions?.length) lines.push('Разрешены · ' + data.exceptions.join(', '))
  }
  lines.push('', 'YouTube · накопительная статистика за всё время', 'Без известного хоста · ' + data.unknown)
  section(
    'Новые',
    data.rows.filter((r) => !excluded.has(r.host)).map((r) => cache(r, media)),
  )
  section(
    'Исключены в V2DPI',
    [...excluded].map((host) => cache(current.get(host) || { host }, media)),
  )
  section(
    'История YouTube',
    data.past.map((r) => cache(r)),
  )
  return lines.join('\r\n') + '\r\n'
}

export function downloadReport(data, version) {
  const now = new Date()
  const file = new Blob(['\uFEFF', buildReport(data, version, now.getTime())], {
    type: 'text/plain;charset=utf-8',
  })
  const link = document.createElement('a')
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
  link.download = 'Network-Journal-' + local.toISOString().slice(0, 19).replaceAll(':', '-') + '.txt'
  link.href = URL.createObjectURL(file)
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
}
