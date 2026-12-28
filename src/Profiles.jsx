import React, { useState } from 'react'
import { ChevronDown, Wifi, FileUp } from 'lucide-react'
import { Button } from './ui/button'
import { contextOf } from '../extension/context.mjs'

const routes = {
  youtube: 'YouTube',
  twitter: 'X',
  meta: 'Meta',
  discord: 'Discord',
  telegram: 'Telegram',
  ru: 'Россия',
  foreign: 'Зарубежные сайты',
  remaining: 'Остальные',
  withZapret: 'РКН с поддержкой zapret',
  withoutZapret: 'РКН без поддержки zapret',
}
const modes = {
  direct: 'Напрямую',
  zapret: 'zapret',
  vless: 'VLESS',
  warp: 'WARP',
  ws: 'WebSocket',
  block: 'Блокировка',
  reject: 'Отклонить',
  off: 'Выключено',
}
export const networkName = (data, id) => data.networks?.[id]?.name || 'Сеть неизвестна'
export function profileName(data, id) {
  if (id === 'off') return 'V2DPI выключен'
  if (id === 'cudy') return 'Cudy · без снимка'
  const info = data.profiles?.[id]
  if (!info) return 'Профиль неизвестен'
  return (info.cudy ? 'Cudy ' + info.version : 'V2DPI') + ' · ' + id.slice(0, 6)
}

export function Profile({ data, variant, network, wrap = (label) => label }) {
  const info = data.profiles?.[variant]
  const label = networkName(data, network) + ' · ' + profileName(data, variant)
  if (!info) return wrap(<span>{label}</span>)
  return (
    <details className="snapshot">
      <summary>
        {wrap(
          <>
            {label} <ChevronDown size={13} />
          </>,
        )}
      </summary>
      <div>
        <b>
          {info.cudy
            ? 'Каталог Cudy · ревизия ' + info.version
            : (info.builtin ? 'Встроенный' : 'Пользовательский') + ' · V2DPI ' + info.version}
        </b>
        {Object.entries(info.routes || {})
          .sort(([a], [b]) => Object.keys(routes).indexOf(a) - Object.keys(routes).indexOf(b))
          .map(([k, v]) => (
            <div key={k}>
              {routes[k] || k}
              <span>{modes[v] || v}</span>
            </div>
          ))}
        <b>{info.cudy ? 'Записи в загруженных списках' : 'Правила'}</b>
        {Object.entries(info.counts).map(([k, v]) => (
          <div key={k}>
            {k}
            <span>{v}</span>
          </div>
        ))}
      </div>
    </details>
  )
}
export function Scope({ data, scope, setScope }) {
  const current = data.current ?? { network: 'unknown', variant: 'unknown' }
  const items = [
    current,
    ...Object.keys(data.blocks).map(contextOf).filter(Boolean),
    ...data.events,
    ...(data.access || []),
  ]
  const ids = (key) => [...new Set(items.map((i) => i[key] || 'unknown').concat(scope[key] || []))]
  const networks = ids('network'),
    profiles = ids('variant')
  return (
    <>
      {(current.network !== 'unknown' || current.variant !== 'unknown') && (
        <div className="current" title="Текущая сеть и профиль">
          <Wifi size={14} />
          <small>Сейчас</small>
          <Profile data={data} {...current} />
        </div>
      )}
      {(networks.length > 1 || profiles.length > 1) && (
        <div className="scope">
          <select
            aria-label="Сеть"
            value={scope.network}
            onChange={(e) => setScope({ ...scope, network: e.target.value })}
          >
            <option value="">Все сети</option>
            {networks.map((id) => (
              <option key={id} value={id}>
                {networkName(data, id)}
              </option>
            ))}
          </select>
          <select
            aria-label="Профиль"
            value={scope.variant}
            onChange={(e) => setScope({ ...scope, variant: e.target.value })}
          >
            <option value="">Все профили</option>
            {profiles.map((id) => (
              <option key={id} value={id}>
                {profileName(data, id)}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  )
}
export function NetworkSettings({ data, run, notice }) {
  const { network, variant } = data.current || {}
  const active = data.networks?.[network]
  const [name, setName] = useState(null)
  const value = name ?? active?.name ?? ''
  const file = React.useRef()
  return (
    <>
      <h3>{data.detected ? 'Название текущей сети' : 'Сеть вручную'}</h3>
      <form
        className="networkForm"
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            data.detected &&
            Object.entries(data.networks).some(([id, n]) => id !== network && n.name === value.trim())
          )
            return notice('Такое название уже есть')
          if (await run({ type: 'network', network, name: value })) {
            setName(null)
            notice('Сеть сохранена')
          }
        }}
      >
        <input
          maxLength={40}
          aria-label="Название сети"
          placeholder="Например, дом"
          value={value}
          list={data.detected ? undefined : 'networks'}
          onChange={(e) => setName(e.target.value)}
        />
        <datalist id="networks">
          {Object.entries(data.networks || {}).map(([id, n]) => (
            <option value={n.name} key={id} />
          ))}
        </datalist>
        <Button
          size="sm"
          variant="outline"
          type="submit"
          disabled={(data.detected && !value.trim()) || value.trim() === (active?.name || '')}
        >
          Сохранить
        </Button>
      </form>
      {!data.detected && <p>При смене Wi-Fi выберите или введите другую сеть.</p>}
      {active && (
        <>
          <Profile data={data} network={network} variant={variant} />
          {!data.verified && (
            <>
              <div className="cudyForm">
                <Button size="sm" variant="outline" onClick={() => file.current.click()}>
                  <FileUp />
                  {active.cudy ? 'Заменить каталог Cudy' : 'Загрузить каталог Cudy'}
                </Button>
                {active.cudy && (
                  <Button size="sm" variant="ghost" onClick={() => run({ type: 'cudy', network })}>
                    Отвязать
                  </Button>
                )}
                <input
                  hidden
                  ref={file}
                  type="file"
                  accept=".json"
                  onChange={async (e) => {
                    const f = e.target.files[0]
                    e.target.value = ''
                    if (!f) return
                    if (f.size > 500000) return notice('Слишком большой файл')
                    try {
                      if (!(await run({ type: 'cudy', network, text: await f.text() })))
                        notice('Нужен shared-rules.json от Cudy')
                    } catch {
                      notice('Не удалось прочитать файл')
                    }
                  }}
                />
              </div>
              <p>
                Файл shared-rules.json привязывается к этой сети. После изменения правил загрузите его снова.
              </p>
            </>
          )}
        </>
      )}
    </>
  )
}
