const list = document.querySelector('ul')
const copy = document.querySelector('#copy')
const clear = document.querySelector('#clear')
const status = document.querySelector('#status')

async function refresh(command) {
  copy.disabled = clear.disabled = true
  try {
    const rows = await chrome.runtime.sendMessage(command)
    if (!Array.isArray(rows)) throw Error()
    list.replaceChildren()
    for (const { host, network, server, slow, lastAt } of rows) {
      const li = document.createElement('li')
      const name = document.createElement('strong')
      name.textContent = host
      const last = document.createElement('p')
      last.textContent = lastAt == null ? 'Время неизвестно' : new Date(lastAt).toLocaleString('ru-RU')
      li.append(name, `Сеть: ${network} · HTTP 5xx: ${server} · Задержки: ${slow}`, last)
      list.append(li)
    }
    status.textContent = rows.length ? '' : 'Сбоев пока нет'
    copy.disabled = !rows.length
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(rows.map(row => row.host).join('\n'))
        status.textContent = 'Домены скопированы'
      } catch {
        status.textContent = 'Не удалось скопировать домены'
      }
    }
  } catch {
    list.replaceChildren()
    status.textContent = 'Ошибка хранилища'
  } finally {
    clear.disabled = false
  }
}
clear.onclick = () => refresh('clear')
refresh('list')
