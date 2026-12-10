import { isPublicAddress } from './webhook.js'

export type Source = 'lan' | 'office' | 'public'

/** Classifies a request that already passed the edge-secret check. */
export function classifySource(
  headers: Record<string, string | string[] | undefined>,
  trusted: boolean,
  egressIp: string,
  officeLoopback: boolean,
): Source {
  if (!trusted) return 'public'
  const header = String(headers['x-zing-source'] ?? '').trim()
  if (header === 'lan') return 'lan'
  if (header !== 'relay') return 'public'
  const visitor = String(headers['x-real-ip'] ?? '').trim()
  // A relayed request without a real address means PROXY protocol did not work:
  // everybody would look like the same IP, so office is not trustworthy.
  const allowed = (ip: string): boolean => isPublicAddress(ip) || (officeLoopback && (ip === '127.0.0.1' || ip === '::1'))
  if (visitor === '' || !allowed(visitor)) return 'public'
  return egressIp !== '' && allowed(egressIp) && visitor === egressIp ? 'office' : 'public'
}
