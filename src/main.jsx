import { description, result, WINDOW } from '../extension/switches.mjs'
import { names, downloadReport, switchLine } from './report.mjs'
import Access from './Access'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Archive,
  Globe,
  FileText,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  Copy,
  Download,
  FileUp,
  Pause,
  Play,
  Settings2,
  Trash2,
  Wifi,
  Radio,
  Inbox,
  Search,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { Button } from './ui/button'
import { Tabs, TabsList, TabsTrigger } from './ui/tabs'
import { Switch } from './ui/switch'
import { origins, summarize } from '../extension/journal.mjs'
import { edge, report } from '../extension/recovery.mjs'
import './style.css'

const wide = location.search === '?full'
document.documentElement.classList.toggle('popup', !wide)
const fmt = (n) => n.toLocaleString('ru-RU')
const percent = (f, n) =>
  n
    ? (f && f / n < 0.0005 ? '<0,1' : ((100 * f) / n).toLocaleString('ru-RU', { maximumFractionDigits: 1 })) +
      '%'
    : '—'
const plurals = new Intl.PluralRules('ru')
const requests = (n) => ({ one: 'запрос', few: 'запроса', many: 'запросов' })[plurals.select(n)]
const clock = (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
const day = (t) =>
  new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '')
const stamp = (t) => (t ? day(t) + ' · ' + clock(t) : 'Время неизвестно')
const labels = { network: 'Сеть', server: 'HTTP 5xx', slow: 'Ответ ≥ 3 с', buffering: 'Буферизация' }
const filters = [
  'Все',
  'Медиа',
  'Картинки',
  'API',
  'Страницы',
  'Фреймы',
  'Скрипты',
  'Стили',
  'Шрифты',
  'Прочее',
]
function Icon({ label, children, ...props }) {
  return (
    <Button variant="ghost" size="icon-sm" title={label} aria-label={label} {...props}>
      {children}
    </Button>
  )
}
function Empty({ children }) {
  return (
    <div className="empty">
      <Inbox size={20} />
      {children}
    </div>
  )
}

function Chart({ stats, events, hours }) {
  const { points, start, size } = stats
  const [at, setAt] = useState(null)
  const max = Math.max(...points.map((p) => p.failed), 1)
  const x = (i) => (i * 400) / (points.length - 1)
  const y = (i) => 89 - (points[i].failed * 80) / max
  const line = points.reduce(
    (s, p, i) =>
      i
        ? s +
          ' C' +
          (x(i - 1) + x(i)) / 2 +
          ' ' +
          y(i - 1) +
          ' ' +
          (x(i - 1) + x(i)) / 2 +
          ' ' +
          y(i) +
          ' ' +
          x(i) +
          ' ' +
          y(i)
        : 'M0 ' + y(0),
    '',
  )
  const current = points[at]
  const label = (time) => (hours === 168 ? day(time) : clock(time))
  const marks = new Map()
  for (const e of events) {
    const i = Math.floor((e.time - start) / size)
    if (points[i]) marks.set(i, [...(marks.get(i) ?? []), e])
  }
  return (
    <div
      className="chart"
      role="group"
      aria-label="Сбои по времени"
      tabIndex={0}
      onPointerMove={(e) => {
        const b = e.currentTarget.getBoundingClientRect()
        setAt(
          Math.min(
            points.length - 1,
            Math.max(0, Math.round(((e.clientX - b.left) / b.width) * (points.length - 1))),
          ),
        )
      }}
      onPointerLeave={() => setAt(null)}
      onBlur={() => setAt(null)}
      onKeyDown={(e) => {
        if (['ArrowRight', 'ArrowLeft'].includes(e.key)) {
          e.preventDefault()
          setAt(Math.max(0, Math.min(points.length - 1, (at ?? 0) + (e.key === 'ArrowRight' ? 1 : -1))))
        }
      }}
    >
      <svg viewBox="0 0 400 98" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="fade" x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".17" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
          </linearGradient>
        </defs>
        {[9, 49, 89].map((v) => (
          <path
            key={v}
            d={'M0 ' + v + 'H400'}
            stroke="var(--border)"
            strokeDasharray={v === 89 ? '' : '3 4'}
          />
        ))}
        <path d={line + ' L400 90 H0 Z'} fill="url(#fade)" />
        <path
          d={line}
          stroke={stats.total ? 'currentColor' : 'var(--border)'}
          strokeWidth="2"
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
        {[...marks.keys()].map((i) => (
          <path key={i} d={'M' + x(i) + ' 6V89'} stroke="var(--chart-1)" strokeDasharray="3 3" />
        ))}
        {current && <path d={'M' + x(at) + ' 3V90'} stroke="currentColor" opacity=".45" />}
      </svg>
      {[...marks.keys()].map((i) => (
        <i key={i} style={{ left: x(i) / 4 + '%', top: '91%' }} />
      ))}
      {current && (
        <>
          <i className="cursor" style={{ left: x(at) / 4 + '%', top: y(at) / 0.98 + '%' }} />
          <div className={'tip ' + (at >= points.length / 2 ? 'left' : '')} style={{ left: x(at) / 4 + '%' }}>
            <b>
              {label(current.time)} · {fmt(current.failed)} сб.
            </b>
            <br />
            {fmt(current.total)} {requests(current.total)} · {percent(current.failed, current.total)}
            {marks
              .get(at)
              ?.slice(-2)
              .map((e, i) => (
                <div key={i}>
                  {clock(e.time)} · {names[e.label]} {e.profile && '· ' + e.profile}
                </div>
              ))}
          </div>
        </>
      )}
      {!stats.total && !current && <span className="blank">Нет запросов за период</span>}
      <div className="axis">
        {[0, 1, 2, 3].map((i) => (
          <span key={i}>{label(points[Math.round((i * (points.length - 1)) / 3)].time)}</span>
        ))}
      </div>
    </div>
  )
}
function SiteIcon({ name, site }) {
  const [broken, setBroken] = useState(false)
  const host =
    name === 'YouTube' || edge.test(name) || name.endsWith('.googlevideo.com')
      ? 'www.youtube.com'
      : site || (name.endsWith('.twimg.com') ? 'x.com' : name)
  if (host === 'www.youtube.com')
    return (
      <div className="siteIcon" aria-hidden="true" title={host}>
        <svg width="17" height="13" viewBox="0 0 18 13">
          <rect width="18" height="13" rx="4" fill="#ff0033" />
          <path d="M7 3.5v6l5-3z" fill="white" />
        </svg>
      </div>
    )
  const src = new URL(chrome.runtime.getURL('/_favicon/'))
  src.searchParams.set('pageUrl', 'https://' + host + '/')
  src.searchParams.set('size', '32')
  return (
    <div className="siteIcon" aria-hidden="true" title={host}>
      {broken ? (
        <Globe size={16} />
      ) : (
        <img alt="" loading="lazy" src={src.href} onError={() => setBroken(true)} />
      )}
    </div>
  )
}
function GeminiEvent({ event, notice }) {
  const time = (t) => new Date(t).toLocaleTimeString('ru-RU')
  const lines = event.requests.map((r) =>
    [time(r.time), r.host, r.generate ? 'Генерация' : '', r.code].filter(Boolean).join(' · '),
  )
  async function copyEvent() {
    try {
      await navigator.clipboard.writeText(
        [names[event.label], new Date(event.time).toLocaleString('ru-RU'), ...lines].join('\n'),
      )
      notice('Отчёт скопирован')
    } catch {
      notice('Не удалось скопировать')
    }
  }
  return (
    <details className="geminiEvent">
      <summary>
        <SiteIcon name="gemini.google.com" />
        <b>{names[event.label]}</b>
        <small>
          {day(event.time)} · {time(event.time)}
        </small>
        <ChevronDown size={14} />
      </summary>
      <div className="geminiBody">
        <div className="geminiHead">
          <span>{lines.length ? 'Запросы за 20 с до сбоя' : 'Нет данных о запросах'}</span>
          <Button size="sm" variant="outline" onClick={copyEvent}>
            <Copy /> Отчёт
          </Button>
        </div>
        {event.requests.map((r, i) => (
          <div className="geminiRequest" key={i}>
            <small>{time(r.time)}</small>
            <span>
              {r.host}
              {r.generate && <small> · Генерация</small>}
            </span>
            <code>{r.code}</code>
          </div>
        ))}
      </div>
    </details>
  )
}
function Row({ name, site, amount, info, children, onClick }) {
  const [expanded, toggle] = useState(false)
  return (
    <div className="entry">
      <button
        className="row"
        aria-expanded={onClick ? undefined : expanded}
        onClick={onClick ?? (() => toggle(!expanded))}
      >
        <SiteIcon key={site || name} name={name} site={site} />
        <span>{name}</span>
        <small>{info}</small>
        <b>{amount}</b>
        {onClick ? (
          <ArrowUpRight size={14} />
        ) : (
          <ChevronDown className={expanded ? 'rotate-180' : ''} size={14} />
        )}
      </button>
      {expanded && <div className="details">{children}</div>}
    </div>
  )
}
function Codes({ codes }) {
  return Object.entries(codes)
    .sort((a, b) => b[1] - a[1])
    .map(([code, n]) => (
      <div key={code}>
        <code>{code}</code> × {fmt(n)}
      </div>
    ))
}
function Dashboard({ data, run, notice }) {
  const [tab, setTab] = useState('Обзор'),
    [hours, setHours] = useState(24),
    [kind, setKind] = useState('Все')
  const [domain, setDomain] = useState(''),
    [search, setSearch] = useState(''),
    [confirm, setConfirm] = useState(false)
  const file = useRef()
  const [paste, setPaste] = useState(false),
    [raw, setRaw] = useState('')
  const [section, setSection] = useState('Новые')
  const [exporting, setExporting] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (tab !== 'YouTube' || section !== 'V2DPI') return
    const deadlines = (data.switches ?? [])
      .filter((r) => !r.target)
      .map((r) => r.time + WINDOW)
      .filter((t) => t > now)
    if (!deadlines.length) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(...deadlines) - Date.now() + 1))
    return () => clearTimeout(timer)
  }, [tab, section, data.switches, now])
  async function download() {
    setExporting(true)
    try {
      // The list command flushes pending network and access counters before reading.
      const snapshot = await chrome.runtime.sendMessage({ type: 'list' })
      if (!snapshot) throw Error()
      downloadReport(snapshot, chrome.runtime.getManifest().version)
    } catch {
      notice('Не удалось скачать отчёт')
    } finally {
      setExporting(false)
    }
  }
  const [checking, setChecking] = useState('')
  const groups = {
    Новые: data.rows.filter((r) => !data.excluded.includes(r.host)),
    Исключены: data.excluded.map(
      (host) => data.rows.find((r) => r.host === host) ?? { host, network: 0, server: 0, slow: 0, total: 0 },
    ),
    История: data.past,
    V2DPI: data.switches ?? [],
  }
  const stats = summarize(data.blocks, Date.now(), hours, kind, domain)
  const events = data.events.filter((e) => e.time >= stats.start).reverse()
  function go(t) {
    setPaste(false)
    setRaw('')
    setTab(t)
    setSearch('')
    setDomain('')
    setConfirm(false)
  }
  const match = (s) => s.toLowerCase().includes(search.trim().toLowerCase())
  const overview = tab === 'Обзор',
    cdn = tab === 'YouTube',
    decisions = cdn && section === 'V2DPI',
    settings = tab === 'Настройки',
    history = tab === 'Архив'
  const rows = (overview ? stats.rows : cdn ? groups[section] : data.archive).filter(
    (r) => match(r.name ?? r.host) || (r.target && match(r.target)) || (r.hosts && [...r.hosts].some(match)),
  )
  const hosts = decisions
    ? [...new Set(rows.flatMap((r) => [r.host, r.target].filter(Boolean)))]
    : rows.flatMap((r) => (r.host ? [r.host] : [...r.hosts]))
  async function permission(which, value) {
    const request = which === 'all' ? { origins } : { permissions: ['nativeMessaging'] }
    try {
      if (value && !(await chrome.permissions.request(request))) return notice('Разрешение не предоставлено')
      if (!value) await chrome.permissions.remove(request)
      await run(which === 'all' ? { type: 'list' } : { type: 'profile', value })
    } catch {
      notice('Не удалось изменить доступ')
    }
  }
  async function check(host) {
    setChecking(host)
    try {
      if (!(await chrome.runtime.sendMessage({ type: 'check', host }))) notice('Обновите список и повторите')
      await run()
    } catch {
      notice('Проверка недоступна')
    } finally {
      setChecking('')
    }
  }
  async function copyReport() {
    try {
      const week = summarize(data.blocks, Date.now(), 168, 'Медиа', 'YouTube')
      await navigator.clipboard.writeText(
        decisions ? rows.map((r) => switchLine(r, Date.now())).join('\n') : report(rows, data, week.rows),
      )
      notice('Отчёт скопирован')
    } catch {
      notice('Не удалось скопировать')
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(hosts.join('\n'))
      notice('Домены скопированы')
    } catch {
      notice('Не удалось скопировать')
    }
  }
  return (
    <>
      <header>
        <span className="brand">
          <Activity size={18} />
        </span>
        <h1>Журнал сети</h1>
        <Button
          variant="outline"
          size="sm"
          title="Скачать сводный отчёт за 7 дней и статистику YouTube"
          onClick={download}
          disabled={exporting}
        >
          <Download /> Скачать .txt
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="pauseToggle"
          aria-label={data.paused ? 'Продолжить' : 'Пауза'}
          onClick={() => run({ type: 'pause', value: !data.paused })}
          title={data.paused ? 'Возобновить сбор' : 'Приостановить сбор'}
        >
          {data.paused ? <Play /> : <Pause />}
          <span>{data.paused ? 'Продолжить' : 'Пауза'}</span>
        </Button>
        {!wide && (
          <Icon
            label="Открыть в новой вкладке"
            onClick={() => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?full') })}
          >
            <SquareArrowOutUpRight />
          </Icon>
        )}
        <Icon label="Настройки" onClick={() => go(settings ? 'Обзор' : 'Настройки')}>
          <Settings2 />
        </Icon>
      </header>
      {settings ? (
        <section className="settings">
          <h2>
            <Icon label="Назад" onClick={() => go('Обзор')}>
              <ArrowLeft />
            </Icon>
            Настройки
          </h2>
          <label>
            Все сайты
            <Switch checked={data.all} onCheckedChange={(v) => permission('all', v)} />
          </label>
          <p>Без этого доступа журнал видит только YouTube и Google Video.</p>
          <label>
            Помощь при зависании YouTube
            <Switch checked={data.assist} onCheckedChange={(value) => run({ type: 'assist', value })} />
          </label>
          <p>
            При ошибке можно продолжить с последней позиции. При зависании можно временно пропустить
            видеосервер в этой вкладке.
          </p>
          <label>
            Профиль V2DPI
            <Switch checked={data.trackProfile} onCheckedChange={(v) => permission('profile', v)} />
          </label>
          <p>
            {data.paused
              ? 'Сбор приостановлен'
              : data.profile ||
                (data.trackProfile
                  ? data.connectionError
                    ? 'Нет связи с помощником V2DPI. ' + data.connectionError
                    : 'Подключение к V2DPI…'
                  : 'Для отметок о смене профиля нужен локальный помощник на Mac.')}
          </p>
          {data.netlog && (
            <>
              <h3>
                Синхронизация · {data.netlog.source === 'pc-cudy' ? 'ПК через Cudy' : 'MacBook через V2DPI'}
              </h3>
              <p>
                {data.paused
                  ? 'Отправка приостановлена'
                  : data.netlog.failed
                    ? 'Пакеты в очереди. Повтор через 5 минут.'
                    : data.netlog.last
                      ? 'Отправлено ' + new Date(data.netlog.last).toLocaleString('ru-RU')
                      : 'Первая отправка в течение 5 минут'}
              </p>
            </>
          )}
          <div className="actions">
            <Button size="sm" variant="outline" onClick={() => file.current.click()}>
              <FileUp />
              {data.archive.length ? 'Заменить архив' : 'Импорт журнала'}
            </Button>
            <input
              hidden
              ref={file}
              type="file"
              accept=".txt,text/plain"
              onChange={async (e) => {
                const f = e.target.files[0]
                e.target.value = ''
                if (!f) return
                if (f.size > 400000) return notice('Слишком большой файл')
                try {
                  if (await run({ type: 'import', text: await f.text() })) go('Архив')
                } catch {
                  notice('Не удалось прочитать файл')
                }
              }}
            />
            <Button size="sm" variant="outline" onClick={() => setPaste(!paste)}>
              Из текста
            </Button>
            {data.archive.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => go('Архив')}>
                Архив
              </Button>
            )}
          </div>
          {paste ? (
            <>
              <textarea
                aria-label="Текст старого журнала"
                rows={4}
                maxLength={200000}
                placeholder="Вставьте строки старого журнала или YouTube CDN"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
              />
              <Button
                size="sm"
                disabled={!raw.trim()}
                onClick={async () => {
                  const yt = !raw.includes('ошибок открытия страницы')
                  if (await run({ type: yt ? 'importCDN' : 'import', text: raw }))
                    go(yt ? 'YouTube' : 'Архив')
                }}
              >
                Загрузить сводку
              </Button>
            </>
          ) : (
            <p>Текстовая сводка старого журнала хранится отдельно от графика.</p>
          )}
          <footer>
            {confirm ? (
              <>
                <span>Удалить всю историю, включая архив?</span>
                <Button variant="outline" size="sm" onClick={() => setConfirm(false)}>
                  Отмена
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={async () => {
                    if (await run({ type: 'clear' })) go('Обзор')
                  }}
                >
                  Удалить
                </Button>
              </>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>
                <Trash2 />
                Очистить журнал
              </Button>
            )}
          </footer>
        </section>
      ) : (
        <>
          {history ? (
            <h2>
              <Icon label="Назад" onClick={() => go('Настройки')}>
                <ArrowLeft />
              </Icon>
              Архив · {fmt(rows.reduce((n, r) => n + r.count, 0))} сбоев
            </h2>
          ) : (
            <Tabs value={tab} onValueChange={go}>
              <TabsList className="w-full">
                {['Обзор', 'Доступ', 'YouTube', 'События'].map((t) => (
                  <TabsTrigger key={t} value={t}>
                    {t}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          {data.paused ? (
            <div className="strip">Сбор приостановлен</div>
          ) : !data.all && (overview || tab === 'Доступ') ? (
            <button className="strip" onClick={() => permission('all', true)}>
              Только YouTube <b>Включить все сайты ↗</b>
            </button>
          ) : null}
          {(overview || tab === 'События' || tab === 'Доступ') && (
            <>
              <div className="top">
                <h2>
                  {domain ? (
                    <>
                      <Icon
                        label="Все домены"
                        onClick={() => {
                          setSearch('')
                          setDomain('')
                        }}
                      >
                        <ArrowLeft />
                      </Icon>
                      {domain}
                    </>
                  ) : overview ? (
                    'Сетевые сбои'
                  ) : tab === 'Доступ' ? (
                    'Отказы в доступе'
                  ) : (
                    'События'
                  )}
                </h2>
                <div className="period">
                  {[
                    [6, '6 ч'],
                    [24, '24 ч'],
                    [168, '7 д'],
                  ].map(([n, title]) => (
                    <button key={n} aria-pressed={hours === n} onClick={() => setHours(n)}>
                      {title}
                    </button>
                  ))}
                </div>
              </div>
              {tab === 'Доступ' ? (
                <Access
                  data={data}
                  start={Date.now() - hours * 3600000}
                  notice={notice}
                  SiteIcon={SiteIcon}
                />
              ) : overview ? (
                <>
                  <div className="metrics">
                    <strong>{fmt(stats.failed)}</strong>
                    <span>
                      из {fmt(stats.total)} {plurals.select(stats.total) === 'one' ? 'запроса' : 'запросов'}
                    </span>
                    <b>{percent(stats.failed, stats.total)}</b>
                  </div>
                  <Chart stats={stats} events={events} hours={hours} key={hours} />
                  {events.length > 0 && (
                    <button className="eventLink" onClick={() => go('События')}>
                      <i />
                      {names[events[0].label]} · {clock(events[0].time)}
                      <ArrowUpRight size={13} />
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="status">
                    <Radio size={16} />
                    {data.paused ? 'Сбор приостановлен' : data.profile || 'Профиль V2DPI неизвестен'}
                  </div>
                  {!events.length && <Empty>За этот период событий нет</Empty>}
                  {events.map((e, i) =>
                    e.requests ? (
                      <GeminiEvent key={e.time} event={e} notice={notice} />
                    ) : (
                      <div className="event" key={i}>
                        <Wifi size={16} />
                        <div>
                          <b>{names[e.label]}</b>
                          {e.profile && <p>{e.profile}</p>}
                        </div>
                        <small>{stamp(e.time)}</small>
                      </div>
                    ),
                  )}
                </>
              )}
            </>
          )}
          {cdn && (
            <>
              <div className="top">
                <h2>Видеосерверы</h2>
                {data.version && <small title={data.profile}>V2DPI {data.version}</small>}
              </div>
              <div className="period sections">
                {Object.keys(groups).map((k) => (
                  <button
                    key={k}
                    aria-pressed={section === k}
                    onClick={() => {
                      setSection(k)
                      setSearch('')
                    }}
                  >
                    {k} <span>{groups[k].length}</span>
                  </button>
                ))}
              </div>
              {section === 'Новые' && !!data.unknown && <p>Без известного хоста · {data.unknown}</p>}
              {section === 'Исключены' &&
                (data.groups?.length ? (
                  <details className="policy">
                    <summary>Исключённые группы · {data.groups.length}</summary>
                    {data.groups.map((g) => (
                      <div key={g}>{g}</div>
                    ))}
                    {!!data.exceptions.length && <p>Разрешены внутри групп</p>}
                    {data.exceptions.map((h) => (
                      <div key={h}>{h}</div>
                    ))}
                  </details>
                ) : (
                  <p>
                    {data.version && data.excluded.length
                      ? 'Именные исключения выбранного профиля V2DPI'
                      : 'Нет подтверждённых исключений'}
                  </p>
                ))}
              {decisions && (
                <p className="switchHint">
                  {data.verified
                    ? 'Пропуски по правилам профиля · 7 дней, до 200 записей'
                    : !data.trackProfile
                      ? 'Для новых записей включите «Профиль V2DPI» в настройках'
                      : data.paused
                        ? 'Сбор приостановлен'
                        : 'Помощник не подтвердил активный профиль V2DPI'}
                </p>
              )}
            </>
          )}
          {(cdn || overview || history) && (
            <>
              <div className="tools">
                <div className="search">
                  <Search size={14} />
                  <input
                    aria-label="Поиск домена"
                    placeholder="Поиск домена"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                {overview && (
                  <select aria-label="Тип запроса" value={kind} onChange={(e) => setKind(e.target.value)}>
                    {filters.map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                )}
                {cdn && (
                  <Button
                    size="sm"
                    onClick={copyReport}
                    disabled={!hosts.length}
                    title="Скопировать отчёт"
                    aria-label="Скопировать отчёт"
                  >
                    <FileText /> Отчёт
                  </Button>
                )}
                <Icon label="Копировать домены" onClick={copy} disabled={!hosts.length}>
                  <Copy />
                </Icon>
              </div>
              {!rows.length && (
                <Empty>
                  {search
                    ? 'Совпадений нет'
                    : cdn
                      ? section === 'Новые'
                        ? 'Новых эпизодов нет'
                        : 'Здесь пока пусто'
                      : events.some((e) => e.requests)
                        ? 'Сетевых сбоев за период нет'
                        : 'Сбоев пока нет'}
                </Empty>
              )}
              {rows.map((r) =>
                decisions ? (
                  <Row
                    key={r.key}
                    name={r.host.replace(/\.googlevideo\.com$/, '')}
                    site="www.youtube.com"
                    info={clock(r.time)}
                    amount={r.target ? r.ms + ' мс' : '—'}
                  >
                    <p>
                      {day(r.time)} · {new Date(r.time).toLocaleTimeString('ru-RU')} · V2DPI {r.version}
                    </p>
                    <div>{r.host}</div>
                    <div>{description(r)}</div>
                    <code>{r.code}</code>
                    <div className="probe">
                      {r.target && <div>{r.target}</div>}
                      <div>{result(r, Math.max(now, Date.now()))}</div>
                    </div>
                  </Row>
                ) : overview ? (
                  <Row
                    key={tab + r.name}
                    name={r.name}
                    site={r.site}
                    amount={fmt(r.failed)}
                    info={percent(r.failed, r.total)}
                    onClick={
                      r.name === 'YouTube'
                        ? () => {
                            setDomain(r.name)
                            setSearch('')
                          }
                        : undefined
                    }
                  >
                    <p>
                      {fmt(r.total)} {requests(r.total)} · {stamp(r.last)}
                    </p>
                    <p>
                      {Object.entries(r.types)
                        .map(([k, n]) => k + ' ' + fmt(n))
                        .join(' · ')}
                    </p>
                    {r.site && r.site !== r.name && <p>Источник последнего сбоя · {r.site}</p>}
                    <Codes codes={r.codes} />
                  </Row>
                ) : (
                  <Row
                    key={tab + section + r.host + (r.archivedAt ?? '')}
                    name={r.host}
                    amount={r.total === 0 ? '—' : fmt(r.count ?? r.total)}
                    info={history ? r.days + ' дн.' : r.lastAt ? day(r.lastAt) : ''}
                  >
                    {history ? (
                      <>
                        <p>
                          {r.last} · ошибок открытия страниц {r.pages}
                        </p>
                        <Codes codes={r.codes} />
                      </>
                    ) : (
                      <>
                        {r.archivedAt && <p>В истории с {stamp(r.archivedAt)}</p>}
                        {r.lastAt ? (
                          <p>Последний сбой · {stamp(r.lastAt)}</p>
                        ) : (
                          <p>
                            {section === 'Исключены'
                              ? 'Сбоев не зарегистрировано'
                              : 'Нет записей о сбоях с известной датой'}
                          </p>
                        )}
                        {r.context && <p>{r.context}</p>}
                        {Object.entries(labels).map(([k, l]) =>
                          r[k] ? (
                            <div key={k}>
                              {l} · {r[k]}
                            </div>
                          ) : null,
                        )}
                        {r.retry && (
                          <div>
                            Повтор · {r.retry.status} · {stamp(r.retry.at)}
                          </div>
                        )}
                        {r.check && (
                          <div className="probe">
                            <div>Сервер · {r.check.result}</div>
                            <div>YouTube · {r.check.control}</div>
                            <p>Проверка доступности · {stamp(r.check.at)}</p>
                          </div>
                        )}
                        {section === 'Новые' && (
                          <div className="rowActions">
                            {edge.test(r.host) && !!r.lastAt && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!!checking || data.paused}
                                onClick={() => check(r.host)}
                              >
                                <Activity />
                                {checking === r.host ? 'Проверяем…' : 'Проверить'}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={checking === r.host || r.retry?.status === 'Проверяем…'}
                              onClick={async () => {
                                if (
                                  await run({
                                    type: 'archiveCDN',
                                    entries: [{ host: r.host, lastAt: r.lastAt }],
                                  })
                                )
                                  notice('Список обновлён')
                              }}
                            >
                              <Archive />В историю
                            </Button>
                          </div>
                        )}
                      </>
                    )}
                  </Row>
                ),
              )}
            </>
          )}
        </>
      )}
    </>
  )
}
function App() {
  const [data, setData] = useState(null),
    [message, setMessage] = useState('')
  const timer = useRef(),
    request = useRef(0)
  function notice(text) {
    setMessage(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setMessage(''), 3000)
  }
  async function run(cmd = { type: 'list' }) {
    const n = ++request.current
    try {
      const next = await chrome.runtime.sendMessage(cmd)
      if (!next) throw Error()
      if (n === request.current) setData(next)
      return true
    } catch {
      notice(cmd.type.startsWith('import') ? 'Не удалось разобрать сводку' : 'Ошибка чтения журнала')
      return false
    }
  }
  useEffect(() => {
    let refresh
    function changed(diff, area) {
      if (area === 'local' || diff.live) {
        refresh ??= setTimeout(() => {
          refresh = null
          run()
        }, 550)
      }
    }
    chrome.storage.onChanged.addListener(changed)
    run()
    const interval = setInterval(() => run(), 30000)
    return () => {
      clearTimeout(refresh)
      clearInterval(interval)
      chrome.storage.onChanged.removeListener(changed)
    }
  }, [])
  return (
    <main>
      {data ? <Dashboard data={data} run={run} notice={notice} /> : <Empty>{message || 'Загрузка…'}</Empty>}
      {message && data && <aside role="status">{message}</aside>}
    </main>
  )
}
createRoot(document.getElementById('root')).render(<App />)
