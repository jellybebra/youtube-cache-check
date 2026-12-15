const list = document.querySelector('ul')
const copy = document.querySelector('#copy')
const clear = document.querySelector('#clear')
const status = document.querySelector('#status')
const missing = document.querySelector('#missing')
let hosts = []

function render(row) {
  const li = document.createElement('li')
  const name = document.createElement('strong')
  name.textContent = row.host
  const total = document.createElement('b')
  total.textContent = '×' + row.total
  const details = document.createElement('p')
  for (const [label, value] of [
    ['Сеть', row.network], ['HTTP 5xx', row.server],
    ['Ответ ≥ 3 с', row.slow], ['Буферизация', row.buffering]
  ]) {
    if (!value) continue
    const part = document.createElement('span')
    part.textContent = label + ' · ' + value
    details.append(part)
  }
  const last = document.createElement('time')
  last.textContent = row.lastAt == null ? 'Время неизвестно' : new Date(row.lastAt).toLocaleString('ru-RU')
  li.append(name, total, details, last)
  return li
}

async function refresh(command = 'list') {
  try {
    const { rows, unknown } = await chrome.runtime.sendMessage(command)
    list.replaceChildren(...rows.map(render))
    hosts = rows.map(row => row.host)
    missing.textContent = unknown ? 'Зависания без известного CDN · ' + unknown : ''
    status.textContent = rows.length || unknown ? '' : 'Сбоев пока нет'
    copy.disabled = !rows.length
    clear.disabled = !rows.length && !unknown
  } catch {
    status.textContent = 'Не удалось прочитать журнал'
  }
}

copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(hosts.join('\n'))
    status.textContent = 'Домены скопированы'
  } catch {
    status.textContent = 'Не удалось скопировать домены'
  }
}
clear.onclick = () => refresh('clear')
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.journal || changes.unknown)) refresh()
})
refresh()
