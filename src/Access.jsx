import React, { useState } from 'react'
import { ChevronDown, Copy, Search, ShieldCheck } from 'lucide-react'
import { Button } from './ui/button'
import { accessGroups, reasons } from '../extension/access.mjs'
import { accessRows, accessLines, scopeName } from './report.mjs'
const stamp = (t) =>
  new Date(t)
    .toLocaleString('ru-RU', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    .replace('.', '')
const label = (r) =>
  [
    r.scope === 'request' ? 'Запрос' : null,
    r.kind === 'denied' && r.status ? null : reasons[r.kind],
    r.status ? 'HTTP ' + r.status : null,
  ]
    .filter(Boolean)
    .join(' · ')
export default function Access({ data, start, notice, SiteIcon }) {
  const [scope, setScope] = useState('all')
  const [query, setQuery] = useState('')
  if (!data.access) {
    return (
      <div className="empty text-center">
        Чтобы включить сбор отказов, откройте chrome://extensions и обновите «Журнал сети» кнопкой ↻.
      </div>
    )
  }
  const groups = accessGroups(accessRows(data), start, scope, query.trim().toLowerCase())
  async function report() {
    const lines = accessLines(groups)
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      notice('Отчёт скопирован')
    } catch {
      notice('Не удалось скопировать')
    }
  }
  return (
    <>
      <div className="tools accessTools">
        <div className="search">
          <Search size={14} />
          <input
            aria-label="Поиск домена"
            placeholder="Поиск"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select aria-label="Где отказано в доступе" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">Все</option>
          <option value="page">Страницы</option>
          <option value="request">Запросы</option>
        </select>
        <Button size="sm" onClick={report} disabled={!groups.length} title="Скопировать отчёт">
          <Copy />
          Отчёт
        </Button>
      </div>
      {!groups.length && (
        <div className="empty">
          <ShieldCheck size={17} />
          {query ? 'Совпадений нет' : 'За этот период отказов нет'}
        </div>
      )}
      {groups.map((g) => (
        <details className="accessGroup" key={g.site}>
          <summary>
            <SiteIcon name={g.site} />
            <span>
              {g.site}
              <small>{label(g.entries[0])}</small>
            </span>
            <b>{g.count.toLocaleString('ru-RU')}</b>
            <ChevronDown size={14} />
          </summary>
          <div className="accessRows">
            {g.entries.map((r) => (
              <div className="accessItem" key={[r.target, r.scope, r.kind, r.status].join('|')}>
                <div>
                  <b>
                    {scopeName[r.scope]} · {reasons[r.kind]}
                  </b>
                  {r.target !== g.site && <p>{r.target}</p>}
                  <small>{stamp(r.time)}</small>
                </div>
                {r.status && <code>HTTP {r.status}</code>}
                <small>×{r.count}</small>
              </div>
            ))}
          </div>
        </details>
      ))}
    </>
  )
}
