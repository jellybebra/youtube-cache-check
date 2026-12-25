// Isolated content script. Never place signed URLs or video identifiers in the journal.
;(() => {
  if (window !== top || location.origin !== 'https://www.youtube.com') return
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null)
  const watch = () => location.pathname === '/watch' && new URL(location.href).searchParams.get('v')
  const normal = (video) =>
    video?.isConnected &&
    !video.closest('.ad-showing') &&
    video.matches('#movie_player video') &&
    video.duration !== Infinity &&
    !document.querySelector('.ytp-live.ytp-live-badge, .ytp-live-broadcast')
  let close
  function prompt(video, offer, waiting) {
    const id = watch()
    const valid = () => enabled && watch() === id && id && normal(video) && waiting() && navigator.onLine
    if (!valid() || document.hidden || !document.body || video.closest('.ytp-scrubbing')) return false
    const query = new URL(location.href).searchParams
    const initial = query.get('t') || query.get('start') || ''
    const pos = Math.floor(
      video.currentTime || (video.readyState === 0 && /^\d+s?$/.test(initial) ? parseInt(initial, 10) : 0),
    )
    return show(pos, offer, valid)
  }

  function show(pos, offer, valid, failed = false) {
    close?.()
    const box = document.createElement('div')
    const root = box.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = `
      :host{position:fixed;inset:auto 16px 76px auto;z-index:2147483647}
      section{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #ffffff30;
        border-radius:14px;background:#111;color:#fafafa;font:500 14px/1.45 system-ui;
        box-shadow:0 6px 24px #0003;max-width:calc(100vw - 64px);flex-wrap:wrap}
      small{display:block;color:#bbb;font-size:12px}
      button{cursor:pointer;background:white;color:#111;padding:8px 12px;border:0;border-radius:8px;font:inherit}
      button:last-child{padding:4px;color:#ddd;background:transparent;font-size:20px}
      @media(max-width:520px){
        section{display:grid;grid-template-columns:1fr auto;gap:8px 18px}
        button:first-of-type{grid-column:1/3;grid-row:2}
        button:last-child{grid-row:1;grid-column:2}
      }
      button:focus-visible{outline:2px solid #999}
    `
    const panel = document.createElement('section')
    panel.setAttribute('role', 'status')
    const label = document.createElement('div')
    label.textContent = failed ? 'Ошибка плеера' : 'Видео зависло'
    const hint = document.createElement('small')
    if (!failed) label.append(hint)
    const retry = document.createElement('button')
    const dismiss = document.createElement('button')
    dismiss.setAttribute('aria-label', 'Закрыть')
    dismiss.textContent = '×'
    panel.append(label, retry, dismiss)
    root.append(style, panel)
    const stamp = Math.floor(pos / 60) + ':' + String(pos % 60).padStart(2, '0')
    let skip = !!offer.ticket
    function render() {
      hint.textContent = skip ? 'Перезагрузить с ' + stamp + ' · только здесь' : 'Сервер не выбран'
      retry.textContent = skip ? 'Пропустить сервер' : 'Перезагрузить с ' + stamp
      retry.title = skip
        ? 'Пропустить ' + offer.host + ' на время повтора'
        : 'Повторить без блокировки сервера'
    }
    render()
    const start = Date.now()
    const timer = setInterval(() => {
      if (!valid() || !chrome.runtime?.id) return remove()
      if (skip && Date.now() - start > 55000) {
        skip = false
        render()
      }
    }, 500)
    function remove() {
      clearInterval(timer)
      box.remove()
      if (close === remove) close = null
    }
    close = remove
    dismiss.onclick = remove
    retry.onclick = async (event) => {
      if (!event.isTrusted || !valid() || document.hidden) return remove()
      retry.disabled = true
      const ok = !skip || (await send({ type: 'retry', ticket: offer.ticket, position: pos }))
      if (!ok) {
        retry.disabled = false
        skip = false
        render()
        return
      }
      if (!valid() || !box.isConnected || document.hidden) {
        remove()
        if (skip) await send({ type: 'cancelRetry' })
        return
      }
      remove()
      const target = new URL(location.href)
      target.searchParams.delete('start')
      target.searchParams.set('t', pos + 's')
      target.hash = ''
      if (target.href === location.href) location.reload()
      else location.replace(target.href)
    }
    ;(document.fullscreenElement || document.body).append(box)
    return true
  }
  globalThis.journalPrompt = prompt

  // A fatal player error can reset currentTime or remove the video before
  // the buffering timer fires. Keep only the last playing second in this tab.
  let enabled = false
  let last
  function forget() {
    last = undefined
    close?.()
  }
  function setEnabled(value) {
    enabled = value === true
    if (!enabled) forget()
  }
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'assistState') setEnabled(message.enabled)
  })
  send({ type: 'assistState' }).then(setEnabled)
  document.addEventListener('yt-navigate-start', forget)
  window.addEventListener('pagehide', forget)
  document.addEventListener(
    'timeupdate',
    (event) => {
      const video = event.target
      if (
        !enabled ||
        !event.isTrusted ||
        !(video instanceof HTMLVideoElement) ||
        !normal(video) ||
        video.paused ||
        video.seeking ||
        video.error ||
        video.readyState < 2
      )
        return
      const id = watch()
      const pos = Math.floor(video.currentTime)
      last = id && pos > 0 && video.currentTime < video.duration - 1 ? { id, pos } : undefined
    },
    true,
  )

  // Reuse the buffering guard. A player error alone cannot identify a bad
  // cache, so this action must never install a blocking rule or log a stall.
  globalThis.journalCheckError = () => {
    if (!last) return
    if (last.id !== watch()) return forget()
    const point = last
    const valid = () => {
      if (!enabled || last !== point || watch() !== point.id || !navigator.onLine || document.hidden)
        return false
      const player = document.getElementById('movie_player')
      if (!player || player.matches('.ad-showing, .ytp-scrubbing, .ytp-live')) return false
      const error = player.querySelector('.ytp-error-content-wrap')
      return !!(error?.getClientRects().length && error.innerText.trim())
    }
    if (!point.offered && valid()) {
      point.offered = true
      show(point.pos, {}, valid, true)
    }
  }
  const id = watch()
  if (!id) return
  send({ type: 'resume' }).then((attempt) => {
    if (!attempt) return
    let previous,
      progress = 0,
      near = false
    const timer = setInterval(() => {
      const video = document.querySelector('#movie_player video')
      if (watch() !== id || Date.now() >= attempt.until || !chrome.runtime?.id) {
        clearInterval(timer)
        return
      }
      if (!normal(video) || video.paused || video.seeking || video.readyState < 3) {
        previous = undefined
        progress = 0
        return
      }
      const t = video.currentTime
      if (Math.abs(t - attempt.position) < 5) near = true
      if (previous != null && Math.abs(t - previous) > 4) near = Math.abs(t - attempt.position) < 5
      if (previous == null || t <= previous || !near || t - previous > 4) progress = 0
      else progress += t - previous
      previous = t
      if (progress >= 6 && t >= attempt.position + 5) {
        clearInterval(timer)
        send({ type: 'verdict', success: true })
      }
    }, 500)
  })
})()
