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

  function observe(event) {
    const video = event.target
    if (!event.isTrusted || !(video instanceof HTMLVideoElement)) return
    if (!waiting(video)) return cancel(video)
    const position = video.currentTime
    if (waits.get(video)?.position === position) return
    cancel(video)
    const start = Date.now()
    const timer = setTimeout(() => {
      if (!waiting(video) || video.currentTime !== position) return cancel(video)
      // Keep the entry until playback resumes so repeated stalled events count once.
      if (chrome.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'buffering', start, time: Date.now() }).catch(() => {})
      }
    }, 4000)
    waits.set(video, { position, timer })
  }

  for (const type of ['waiting', 'stalled']) document.addEventListener(type, observe, true)
  for (const type of ['playing', 'pause', 'seeking', 'seeked', 'ended', 'emptied', 'error', 'abort', 'loadstart']) {
    document.addEventListener(type, event => {
      if (event.isTrusted) cancel(event.target)
    }, true)
  }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id === chrome.runtime.id && message === 'buffering-ready') reply(true)
  })
})()
