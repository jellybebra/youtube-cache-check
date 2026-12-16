// Capture non-bubbling events, including videos inserted after a YouTube navigation.
(() => {
  const waits = new WeakMap()

  function waiting(video) {
    return video.isConnected && !video.paused && !video.seeking && !video.ended &&
      !video.error && video.playbackRate > 0 && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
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
    const timer = setTimeout(() => {
      if (!waiting(video) || video.currentTime !== position) return observe(video)
      // Keep the entry until playback resumes so repeated events count once.
      if (chrome.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'buffering', start, time: Date.now() })
          .then(offer => {
            if (offer?.ticket) globalThis.journalPrompt?.(video, offer,
              () => waits.get(video)?.timer === timer && video.currentTime === position && waiting(video))
          }).catch(() => {})
      }
    }, 4000)
    waits.set(video, { position, timer })
  }

  for (const type of ['play', 'waiting', 'stalled', 'seeked', 'loadstart', 'timeupdate']) {
    document.addEventListener(type, event => {
      if (event.isTrusted && event.target instanceof HTMLVideoElement) observe(event.target)
    }, true)
  }
  for (const type of ['playing', 'pause', 'seeking', 'ended', 'emptied', 'error', 'abort']) {
    document.addEventListener(type, event => {
      if (event.isTrusted) cancel(event.target)
    }, true)
  }
})()
