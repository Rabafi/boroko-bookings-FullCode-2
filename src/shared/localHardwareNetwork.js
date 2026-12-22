import { isIP } from 'node:net'

// Literal local addresses avoid public DNS resolution for peripheral traffic.
export function isLocalHardwareHost(value) {
  if (typeof value !== 'string') return false
  const host = value.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1') return true
  if (isIP(host) === 6) return /^(?:fc|fd)[0-9a-f]{2}:|^fe[89ab][0-9a-f]:/.test(host)
  if (isIP(host) !== 4) return false
  const [a, b] = host.split('.').map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 169 && b === 254)
}

export function isLocalTerminalBridgeUrl(value) {
  if (typeof value !== 'string' || !value) return false
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && isLocalHardwareHost(url.hostname)
  } catch { return false }
}

export function isLocalHardwareTarget(target) {
  if (target?.type === 'network') return isLocalHardwareHost(target.host)
  if (target?.type !== 'path' || typeof target.path !== 'string') return false
  const shareHost = target.path.match(/^(?:\\\\|\/\/)([^\\/]+)[\\/]/)?.[1]
  if (/^(?:\\\\|\/\/)/.test(target.path) && !shareHost) return false
  if (shareHost === '?') return /^\\\\\?\\[a-z]:\\/i.test(target.path)
  return !shareHost || shareHost === '.' || isLocalHardwareHost(shareHost)
}
