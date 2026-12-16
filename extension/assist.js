// Isolated content script. Never place signed URLs or video identifiers in the journal.
;(() => {
  if (window !== top || location.origin !== 'https://www.youtube.com') return
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null)
  const watch = () => location.pathname === '/watch' && new URL(location.href).searchParams.get('v')
  const normal = (video) =>
    video?.isConnected &&
    !video.closest('.ad-showing') &&
    video.matches('#movie_player video') &&
    Number.isFinite(video.duration) &&
    video.duration > 0 &&
    !document.querySelector('.ytp-live.ytp-live-badge, .ytp-live-broadcast')
  let close
  function prompt(video, offer, waiting) {
    close?.()
    const id = watch()
    const valid = () => watch() === id && id && normal(video) && waiting() && navigator.onLine
    if (!offer?.ticket || !valid() || document.hidden) return
    const box = document.createElement('div')
    const root = box.attachShadow({ mode: 'closed' })
    root.innerHTML = `<style>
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
    </style><section role="status"><div>Видео зависло<small></small></div>
    <button>Пропустить сервер</button><button aria-label="Закрыть">×</button></section>`
    const pos = Math.floor(video.currentTime)
    const stamp = Math.floor(pos / 60) + ':' + String(pos % 60).padStart(2, '0')
    root.querySelector('small').textContent = 'Перезагрузить с ' + stamp + ' · только здесь'
    const [retry, dismiss] = root.querySelectorAll('button')
    retry.title = 'Пропустить ' + offer.host + ' на время повтора'
    const start = Date.now()
    const timer = setInterval(() => {
      if (!valid() || Date.now() - start > 55000 || !chrome.runtime?.id) remove()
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
      const ok = await send({ type: 'retry', ticket: offer.ticket, position: pos })
      if (!ok) {
        retry.textContent = 'Повтор недоступен'
        return
      }
      if (!valid() || !box.isConnected || document.hidden) {
        remove()
        return send({ type: 'cancelRetry' })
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
  }
  globalThis.journalPrompt = prompt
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
