import { inScope } from '../extension/context.mjs'
import { Profile, Scope, NetworkSettings, profileName, networkName } from './Profiles'
import { names, accessRows } from './report.mjs'
import { reasons } from '../extension/access.mjs'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Globe,
  ArrowLeft,
  ChevronDown,
  Settings2,
  Trash2,
  Wifi,
  Inbox,
  History,
} from 'lucide-react'
import { Button } from './ui/button'
import { Switch } from './ui/switch'
import { origins, summarize } from '../extension/journal.mjs'
import { edge } from '../extension/recovery.mjs'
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
          <div
            role="status"
            className={'tip ' + (at >= points.length / 2 ? 'left' : '')}
            style={{ left: x(at) / 4 + '%' }}
          >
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
                  {clock(e.time)} · {names[e.label]} {e.variant && e.profile && '· ' + e.profile}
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
function GeminiEvent({ event }) {
  const time = (t) => new Date(t).toLocaleTimeString('ru-RU')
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
          <span>{event.requests.length ? 'Запросы за 20 с до сбоя' : 'Нет данных о запросах'}</span>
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
function Row({ name, site, amount, info, children, denied }) {
  const [expanded, toggle] = useState(false)
  return (
    <div className="entry">
      <button className="row" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        <SiteIcon key={site || name} name={name} site={site} />
        <span>
          {name}
          {!!denied && <small className="denied">Отказов в доступе · {fmt(denied)}</small>}
        </span>
        <small>{info}</small>
        <b>{amount}</b>
        <ChevronDown className={expanded ? 'rotate-180' : ''} size={14} />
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
function Rate({ item, children }) {
  return (
    <div className="rate">
      <div>{children}</div>
      <small>
        {fmt(item.failed)} из {fmt(item.total)}
      </small>
      <b>{percent(item.failed, item.total)}</b>
    </div>
  )
}
function FailureList({ failures }) {
  const [limit, setLimit] = useState(10)
  if (!failures.length) return null
  return (
    <>
      <h3>Сбои</h3>
      {failures.slice(0, limit).map(({ host, method, code, reason, count }) => (
        <div className="failure" key={[host, method, code, reason].join('|')}>
          <div className="failureTarget">
            {method && <code>{method}</code>}
            <span>{host}</span>
          </div>
          <div className="failureReason">
            {reason && <span>{reasons[reason]}</span>}
            {code && <code>{code.replace('HTTP_', 'HTTP ')}</code>}
          </div>
          <b>{fmt(count)}</b>
        </div>
      ))}
      {failures.length > limit && (
        <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 20)}>
          Показать ещё
        </Button>
      )}
    </>
  )
}
function SiteDetails({ row, data }) {
  const comparisons = [...row.comparisons.values()].sort(
    (a, b) => networkName(data, a.network).localeCompare(networkName(data, b.network)) || b.total - a.total,
  )
  return (
    <div className="siteDetails">
      {(comparisons.length > 1 ||
        comparisons.some((c) => c.network !== 'unknown' || c.variant !== 'unknown')) && (
        <>
          <h3>Сети и профили</h3>
          {comparisons.map((item) => (
            <Profile
              key={item.network + item.variant}
              data={data}
              variant={item.variant}
              network={item.network}
              wrap={(label) => <Rate item={item}>{label}</Rate>}
            />
          ))}
        </>
      )}
      <FailureList failures={row.failures} />
    </div>
  )
}
function Dashboard({ data, run, notice }) {
  const [tab, setTab] = useState('Обзор'),
    [hours, setHours] = useState(24)
  const [scope, setScope] = useState({ network: '', variant: '' }),
    [confirm, setConfirm] = useState(false)
  const time = Date.now()
  const stats = React.useMemo(
    () =>
      summarize(data.blocks, time, hours, 'Все', '', {
        ...scope,
        access: accessRows(data),
      }),
    [data, hours, scope, Math.floor(time / 900000)],
  )
  const events = data.events.filter((e) => e.time >= stats.start && inScope(e, scope)).reverse()
  function go(t) {
    setTab(t)
    window.scrollTo(0, 0)
    setConfirm(false)
  }
  const overview = tab === 'Обзор',
    settings = tab === 'Настройки',
    history = tab === 'Архив'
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
  return (
    <>
      <header>
        <span className="brand">
          <Activity size={18} />
        </span>
        <h1>Журнал сети</h1>
        {data.netlog && (
          <button className="syncStatus" onClick={() => go('Настройки')} title="Синхронизация">
            <i className={data.netlog.failed ? 'waiting' : data.netlog.last ? 'sent' : ''} />
            {data.netlog.failed
              ? 'В очереди'
              : data.netlog.last
                ? 'Отправлено ' + clock(data.netlog.last)
                : 'Синхронизация'}
          </button>
        )}
        <Icon
          label="События"
          aria-pressed={tab === 'События'}
          onClick={() => go(tab === 'События' ? 'Обзор' : 'События')}
        >
          <History />
        </Icon>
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
            Сеть и профиль V2DPI
            <Switch checked={data.trackProfile} onCheckedChange={(v) => permission('profile', v)} />
          </label>
          <p>
            {data.trackProfile
              ? data.connectionError
                ? 'Нет связи с помощником V2DPI. ' + data.connectionError
                : data.profile || 'Подключение к V2DPI…'
              : 'Для автоматического определения нужен помощник на Mac.'}
          </p>
          <NetworkSettings key={data.current?.network} data={data} run={run} notice={notice} />
          {!data.netlog && <p className="syncOff">Сервер не настроен. Данные хранятся на устройстве.</p>}
          {data.netlog && (
            <>
              <h3>
                Синхронизация · {data.netlog.source === 'pc-cudy' ? 'ПК через Cudy' : 'MacBook через V2DPI'}
              </h3>
              <p>
                {data.netlog.failed
                  ? 'Пакеты в очереди. Повтор через 5 минут.'
                  : data.netlog.last
                    ? 'Отправлено ' + new Date(data.netlog.last).toLocaleString('ru-RU')
                    : 'Первая отправка в течение 5 минут'}
              </p>
            </>
          )}
          {!!data.archive.length && (
            <div className="actions">
              <Button size="sm" variant="outline" onClick={() => go('Архив')}>
                Архив
              </Button>
            </div>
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
                    if (await run({ type: 'clear' })) {
                      setScope({ network: '', variant: '' })
                      go('Обзор')
                    }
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
              Архив · {fmt(data.archive.reduce((n, r) => n + r.count, 0))} сбоев
            </h2>
          ) : null}
          {!history && <Scope data={data} scope={scope} setScope={setScope} />}
          {!data.all && overview ? (
            <button className="strip" onClick={() => permission('all', true)}>
              Только YouTube <b>Включить все сайты ↗</b>
            </button>
          ) : null}
          {(overview || tab === 'События') && (
            <>
              <div className="top">
                <h2>
                  {overview ? (
                    'Сетевые сбои'
                  ) : (
                    <>
                      <Icon label="Назад к обзору" onClick={() => go('Обзор')}>
                        <ArrowLeft />
                      </Icon>
                      События
                    </>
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
              {overview ? (
                <>
                  <div className="metrics">
                    <strong>{fmt(stats.failed)}</strong>
                    <span>
                      из {fmt(stats.total)} {plurals.select(stats.total) === 'one' ? 'запроса' : 'запросов'}
                    </span>
                    <b>{percent(stats.failed, stats.total)}</b>
                  </div>
                  <Chart stats={stats} events={events} hours={hours} key={hours} />
                </>
              ) : (
                <>
                  {!events.length && <Empty>За этот период событий нет</Empty>}
                  {events.map((e, i) =>
                    e.requests ? (
                      <GeminiEvent key={e.time} event={e} />
                    ) : (
                      <div className="event" key={i}>
                        <Wifi size={16} />
                        <div>
                          <b>{names[e.label]}</b>
                          <p>
                            {networkName(data, e.network)} · {profileName(data, e.variant)}
                          </p>
                        </div>
                        <small>{stamp(e.time)}</small>
                      </div>
                    ),
                  )}
                </>
              )}
            </>
          )}

          {overview &&
            stats.rows.map((r) => (
              <Row
                key={r.name}
                name={r.name}
                site={r.site}
                denied={r.denied}
                amount={r.total ? fmt(r.failed) : '—'}
                info={r.total ? percent(r.failed, r.total) : ''}
              >
                <SiteDetails row={r} data={data} />
              </Row>
            ))}
          {history &&
            data.archive.map((r) => (
              <Row key={r.host} name={r.host} amount={fmt(r.count)} info={r.days + ' дн.'}>
                <p>
                  {r.last} · ошибок открытия страниц {r.pages}
                </p>
                <Codes codes={r.codes} />
              </Row>
            ))}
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
      notice('Ошибка чтения журнала')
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
