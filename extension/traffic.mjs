// Only inspect metadata synchronously. Never save paths, query strings or IPs.
function privateV4(a, b) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

// URL.hostname normalizes alternate IPv4 spellings and IPv6 compression.
// webRequest.ip can also be an unbracketed IPv6 address.
export function localHost(host) {
  if (!host) return false
  if (host.includes(':')) {
    let ip = host
    if (!host.startsWith('[')) {
      try {
        ip = new URL('http://[' + host + ']').hostname
      } catch {
        return false
      }
    }
    const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/i.exec(ip)
    if (mapped) {
      const first = parseInt(mapped[1], 16)
      return privateV4(first >> 8, first & 255)
    }
    return /^\[(?:::1?\]|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/i.test(ip)
  }
  const name = host.replace(/\.$/, '')
  if (!name.includes('.') || /(?:^|\.)(?:localhost|local|lan|home\.arpa|internal)$/i.test(name)) return true
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(name)) return false
  const [a, b] = name.split('.')
  return privateV4(+a, +b)
}

const trackers =
  /(^|\.)(doubleclick\.net|googleadservices\.com|google-analytics\.com|googlesyndication\.com|googletagmanager\.com|telemetry\.music\.yandex\.net|mc\.yandex\.(ru|com)|ads-api\.x\.com)$/
const endpoints = new Map([
  ['play.google.com', /^\/log(?:\/|$)/],
  ['www.youtube.com', /^\/(?:api\/stats|youtubei\/v1\/log_event)(?:\/|$)/],
  ['chatgpt.com', /^\/ces\/(?:v1\/(?:telemetry|i|t|p)|statsc)(?:\/|$)/],
  ['grok.com', /^\/(?:_data\/v1\/events|api\/(?:statsig|log_metric))(?:\/|$)/],
  ['api.x.com', /^\/(?:1\.1\/)?jot\/client_event(?:\.json)?$/],
])

export function ignoredRequest(d, url) {
  if (localHost(url.hostname) || localHost(d.ip)) return true
  if (d.type === 'main_frame') return false
  if (d.type === 'ping' || d.type === 'csp_report' || d.initiator?.startsWith('chrome-extension://'))
    return true
  const host = url.hostname.replace(/\.$/, '')
  return trackers.test(host) || !!endpoints.get(host)?.test(url.pathname)
}

export function blocked(error) {
  return /^net::ERR_BLOCKED_/.test(error)
}
