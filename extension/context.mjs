// The same interval can contain traffic from several networks and profile revisions.
export const unknown = 'unknown'
export const opaque = (value) => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value)
export const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 16)
export const blockPattern = /^b(\d+)(?::([a-f0-9]{16}|unknown):([a-f0-9]{16}|off|cudy|unknown))?$/
export function contextOf(key) {
  const match = blockPattern.exec(key)
  if (match) return { time: +match[1], network: match[2] || unknown, variant: match[3] || unknown }
}
export function inScope(item, scope) {
  return (
    (!scope.network || scope.network === (item.network || unknown)) &&
    (!scope.variant || scope.variant === (item.variant || unknown))
  )
}
export function blockKey(time, { network, variant }) {
  return 'b' + time + (network === unknown && variant === unknown ? '' : ':' + network + ':' + variant)
}

export function profileFrom(state) {
  if (!state?.generation) return state?.profile === 'V2DPI выключен' ? 'off' : unknown
  if (state.verified && opaque(state.snapshot?.id)) return state.snapshot.id
  return unknown
}

// Accept the shared Cudy catalogue only, never router backups or arbitrary settings.
export async function cudySnapshot(text) {
  const data = JSON.parse(text)
  if (
    !Number.isSafeInteger(data.revision) ||
    data.revision < 1 ||
    !Array.isArray(data.quic) ||
    !data.passwall ||
    typeof data.passwall !== 'object'
  )
    throw Error('Каталог Cudy')
  const counts = {}
  for (const key of [
    'quic',
    'google',
    'social',
    'vercel',
    'ingress',
    'webGeneral',
    'web',
    'certificate',
    'media',
    'cloudfront',
  ]) {
    if (Array.isArray(data[key])) counts[key] = data[key].length
  }
  counts.PassWall = Object.values(data.passwall).reduce((n, v) => n + (Array.isArray(v) ? v.length : 1), 0)
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)))
  const id = Array.from(new Uint8Array(hash).slice(0, 8), (n) => n.toString(16).padStart(2, '0')).join('')
  return { id, cudy: true, version: String(data.revision), counts }
}
