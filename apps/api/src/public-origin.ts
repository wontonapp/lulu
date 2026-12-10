import { isLocalHostname } from './pages/manifest.js'

/** A link for an outside reader cannot be built from this address. */
export class PublicOriginError extends Error {
  readonly code = 'public_origin'
  readonly reason: 'unconfigured' | 'invalid'
  readonly source: 'origin' | 'url'

  constructor(reason: 'unconfigured' | 'invalid', readonly url: string, source: 'origin' | 'url' = reason === 'unconfigured' ? 'origin' : 'url') {
    super(reason === 'unconfigured' ? '对外地址没配置' : source === 'origin' ? '对外地址不是公网地址' : `不是可用的公网 https 地址：${url}`)
    this.reason = reason
    this.source = source
  }
}

function checked(url: string, baseOnly = false, source: 'origin' | 'url' = 'url'): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new PublicOriginError('invalid', url, source)
  }
  if (parsed.protocol !== 'https:' || isLocalHostname(parsed.hostname)) throw new PublicOriginError('invalid', url, source)
  if (baseOnly && (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || parsed.username !== '' || parsed.password !== '')) throw new PublicOriginError('invalid', url, source)
  return parsed.toString()
}

/** The configured app base, or a typed error for an unconfigured/non-public one. */
export function publicOrigin(origin: string): string {
  const value = origin.trim()
  if (value === '') throw new PublicOriginError('unconfigured', value, 'origin')
  return checked(value, true, 'origin').replace(/\/$/, '')
}

export function publicUrl(url: string, origin: string): string {
  if (/^https?:\/\//i.test(url)) {
    checked(url)
    return url
  }
  let base: string
  try {
    base = publicOrigin(origin)
  } catch (error) {
    if (error instanceof PublicOriginError && error.reason === 'unconfigured') throw new PublicOriginError('unconfigured', url, 'origin')
    throw error
  }
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`
}

/** Notifications omit links rather than send intranet ones; null when unusable. */
export function publicLink(origin: string, path: string): string | null {
  try {
    return publicUrl(path, origin)
  } catch {
    return null
  }
}
