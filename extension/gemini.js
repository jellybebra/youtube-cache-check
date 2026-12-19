// Look only at short system notices. Never send text, even when a notice matches.
;(() => {
  if (globalThis.journalGemini) return
  globalThis.journalGemini = true
  const selector = [
    'mat-snack-bar-container',
    '.mat-mdc-snack-bar-container',
    'simple-snack-bar',
    '[role="alert"]',
    '[role="status"]',
    '[aria-live="assertive"]',
    '.cdk-live-announcer-element',
    'snack-bar',
    'toast-message',
    'error-toast',
    '[class*="snackbar"]',
    '[class*="snack-bar"]',
    '[class*="error-message"]',
  ].join(',')
  const privateArea =
    'input,textarea,[contenteditable=true],[role=textbox],user-query,model-response,message-content,rich-textarea,.markdown,[role=log]'
  const seen = new WeakMap()
  function inspect(el) {
    if (!el.isConnected || el.closest(privateArea) || el.querySelector(privateArea)) return
    const text = el.textContent.trim().replace(/\s+/g, ' ')
    if (!text || text.length > 420) return
    const location = /\b(region|country|location|territory|area)\b|регион|стран[аеыу]|местоположен/i
    const unavailable =
      /unavailable|not (?:yet )?(?:available|supported)|isn['’]t (?:yet )?(?:available|supported)|doesn['’]t support|недоступ|не\s+(?:доступ|поддержива)/i
    const kind =
      location.test(text) && unavailable.test(text)
        ? 'geminiRegion'
        : /\b1060\b/.test(text)
          ? 'gemini1060'
          : /something went wrong|что-то пошло не так|произошла ошибка|couldn['’]t (send|complete|generate)|не удалось отправить/i.test(
                text,
              )
            ? 'geminiError'
            : null
    if (!kind) {
      seen.delete(el)
      return
    }
    const last = seen.get(el)
    if (last?.kind === kind && Date.now() - last.time < 2000) return
    seen.set(el, { kind, time: Date.now() })
    if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'gemini', kind }).catch(() => {})
  }
  const observer = new MutationObserver((changes) => {
    if (!chrome.runtime?.id) return observer.disconnect()
    const targets = new Set()
    for (const change of changes) {
      const parent = change.target.nodeType === 1 ? change.target : change.target.parentElement
      const notice = parent?.closest(selector)
      if (notice) targets.add(notice)
      for (const el of change.addedNodes) {
        if (el.nodeType !== 1 || el.closest(privateArea)) continue
        if (el.matches(selector)) targets.add(el)
        el.querySelectorAll(selector).forEach((n) => targets.add(n))
      }
    }
    targets.forEach(inspect)
  })
  observer.observe(document, { subtree: true, childList: true, characterData: true })
})()
