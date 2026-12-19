// Top-level notices only. Do not copy document text, URLs, Ray IDs or snippets.
;(() => {
  if (globalThis.journalAccess) return
  const headers =
    'h1,h2,[role="heading"],[role="alert"],[role="alertdialog"],[role="status"],[aria-live="assertive"],.cf-error-code,.cf-error-details h1, .error-message, .toast-message, mat-snack-bar-container'
  const excluded =
    'form,textarea,input,[contenteditable=true],[role=textbox],[role=log],pre,code,blockquote,user-query,model-response,message-content,rich-textarea,.markdown'
  function classify(text, cloudflare) {
    if (!text || text.length > 400) return
    if (/^sorry,? you have been blocked(?:$|[.!:| –—-])/i.test(text)) return 'cloudflare'
    if (cloudflare && /\b1020\b/.test(text)) return 'cf1020'
    if (cloudflare && /\b1009\b/.test(text)) return 'cf1009'
    if (
      /\b(region|country|location|territory|area|geographic(?:al)?|countries)\b|регион|стран[аеыу]|местоположен/i.test(
        text,
      ) &&
      /unavailable|not (?:yet )?(?:available|supported|allowed|accessible)|(?:isn|aren)['’]t (?:yet )?(?:available|supported)|blocked|restricted|недоступ|не\s+(?:доступ|поддержива)|заблокирован|ограничен/i.test(
        text,
      )
    )
      return 'region'
    if (
      /^(?:(?:error|ошибка)?\s*403\s*[-:–—|·]?\s*)?(?:access (?:denied|forbidden|blocked|restricted)|request (?:blocked|rejected)|forbidden|you (?:have been|are) blocked|you (?:do not|don['’]t) have (?:access|permission to access)|доступ (?:к (?:сайту|ресурсу) )?(?:запрещ[её]н|ограничен|закрыт|заблокирован)|отказано в доступе|нет доступа к (?:сайту|ресурсу))(?:$|[.!:| –—-])/i.test(
        text,
      )
    )
      return cloudflare ? 'cloudflare' : 'denied'
  }
  let previous = '',
    last = 0
  function detect(elements) {
    const cloudflare =
      !!document.querySelector('#cf-error-details,#cf-wrapper,.cf-error-details,.cf-error-code') ||
      /cloudflare/i.test(document.title)
    const result = new Set()
    if (elements.has(document)) result.add(classify(document.title, cloudflare))
    for (const el of elements) {
      if (
        el === document ||
        !el.isConnected ||
        el.closest(excluded) ||
        el.querySelector(excluded) ||
        !el.getClientRects().length
      )
        continue
      result.add(classify(el.textContent.trim().replace(/\s+/g, ' '), cloudflare))
    }
    const kind = ['cf1020', 'cf1009', 'cloudflare', 'region', 'denied'].find((k) => result.has(k))
    if (!kind || (kind === previous && Date.now() - last < 5000)) return
    previous = kind
    last = Date.now()
    chrome.runtime.sendMessage({ type: 'access', kind }).catch(() => {})
  }
  const observer = new MutationObserver((changes) => {
    if (!chrome.runtime?.id) return observer.disconnect()
    const targets = new Set()
    for (const c of changes) {
      const parent = c.target.nodeType === 1 ? c.target : c.target.parentElement
      const current = parent?.closest(headers + ',title')
      if (current) targets.add(current.tagName === 'TITLE' ? document : current)
      for (const node of c.addedNodes) {
        if (node.nodeType !== 1 || node.closest(excluded)) continue
        if (node.matches(headers)) targets.add(node)
        if (node.tagName === 'TITLE') targets.add(document)
        if (node.childElementCount) node.querySelectorAll(headers).forEach((n) => targets.add(n))
      }
    }
    if (targets.size) detect(targets)
  })
  globalThis.journalAccess = {
    scan: () => detect(new Set([document, ...document.querySelectorAll(headers)])),
  }
  const start = () => observer.observe(document, { subtree: true, childList: true, characterData: true })
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'journalAccessEnabled') {
      observer.disconnect()
      if (msg.enabled) start()
    }
  })
  start()
})()
