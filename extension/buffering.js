// Capture non-bubbling events, including videos inserted after a YouTube navigation.
;(() => {
  const waits = new WeakMap()

  function waiting(video) {
    return (
      video.isConnected &&
      !video.paused &&
      !video.ended &&
      !video.error &&
      video.playbackRate > 0 &&
      video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    )
  }

  function cancel(video) {
    const wait = waits.get(video)
    if (!wait) return
    clearTimeout(wait.timer)
    waits.delete(video)
  }

  function observe(video) {
    if (!waiting(video)) return cancel(video)
    const position = video.currentTime
    if (waits.get(video)?.position === position) return
    cancel(video)
    const start = Date.now()
    const wait = { position, start, timer: null }
    waits.set(video, wait)
    const valid = () => waits.get(video) === wait && waiting(video) && video.currentTime === position
    async function check() {
      if (waits.get(video) !== wait || !chrome.runtime?.id) return
      if (!valid()) return observe(video)
      const now = Date.now()
      const delay = video.seeking ? 8000 : 4000
      if (now - start < delay) {
        wait.timer = setTimeout(check, delay - (now - start))
        return
      }
      // A late CDN request or returning to the tab can make a retry possible.
      // Re-evaluate the offer without recording the same stall again.
      const type = wait.reported ? 'hint' : 'buffering'
      wait.reported = true
      try {
        const offer = await chrome.runtime.sendMessage({ type, start, time: now })
        if (!valid() || !offer || !globalThis.journalPrompt) return
        const shown = globalThis.journalPrompt(video, offer, valid)
        if (!shown && valid()) wait.timer = setTimeout(check, 2500)
      } catch {
        // An extension update can invalidate scripts already running in old tabs.
      }
    }
    wait.timer = setTimeout(check, video.seeking ? 8000 : 4000)
  }

  // Some seeks stay in HAVE_METADATA without another waiting or seeked event.
  if (typeof window !== 'undefined' && window === top && location.origin === 'https://www.youtube.com') {
    const guard = setInterval(() => {
      if (!chrome.runtime?.id) return clearInterval(guard)
      globalThis.journalCheckError?.()
      if (document.hidden || location.pathname !== '/watch') return
      const video = document.querySelector('#movie_player video')
      if (video && waiting(video)) observe(video)
    }, 1000)
  }

  for (const type of ['play', 'waiting', 'stalled', 'seeked', 'loadstart', 'timeupdate']) {
    document.addEventListener(
      type,
      (event) => {
        if (event.isTrusted && event.target instanceof HTMLVideoElement) observe(event.target)
      },
      true,
    )
  }
  for (const type of ['playing', 'pause', 'seeking', 'ended', 'emptied', 'error', 'abort']) {
    document.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return
        cancel(event.target)
        if (type === 'seeking' && event.target instanceof HTMLVideoElement && event.target.seeking)
          observe(event.target)
      },
      true,
    )
  }
})()
