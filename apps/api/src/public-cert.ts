import { readFileSync } from 'node:fs'
import { X509Certificate } from 'node:crypto'

import type { ApiConfig } from './config.js'

/** Renewal runs with `--renew-days 30`; static certificates use the same deadline to remind the operator. */
export const PUBLIC_CERT_WARN_DAYS = 30

export type PublicCertState = 'off' | 'no-credentials' | 'missing-cert' | 'ok' | 'expiring' | 'expired'

export interface PublicStatus {
  enabled: boolean
  cert: PublicCertState
  /** Whole days until notAfter; null unless a certificate was readable. */
  days: number | null
  notAfter: string | null
  /** Certificate is a static operator file; there is no automatic renewal. */
  static: boolean
}

/**
 * What the admin page and healthz may say about the public certificate. The
 * credential file stays outside the API sandbox; up.sh records whether it
 * exists and its contents are never read here. `now` is injectable for tests.
 */
export function publicStatus(config: Pick<ApiConfig, 'publicEnabled' | 'dnsCredPresent' | 'echoCertPath' | 'publicCertStatic'>, now = Date.now()): PublicStatus {
  if (!config.publicEnabled) return { enabled: false, cert: 'off', days: null, notAfter: null, static: config.publicCertStatic }
  let cert: X509Certificate
  try {
    cert = new X509Certificate(readFileSync(config.echoCertPath))
  } catch {
    return { enabled: true, cert: config.publicCertStatic || config.dnsCredPresent ? 'missing-cert' : 'no-credentials', days: null, notAfter: null, static: config.publicCertStatic }
  }
  // The expiry still shows without credentials; only renewal is blocked.
  const notAfter = Date.parse(cert.validTo)
  const days = Math.ceil((notAfter - now) / 86_400_000)
  const state: PublicCertState = !config.publicCertStatic && !config.dnsCredPresent ? 'no-credentials' : days < 0 ? 'expired' : days <= PUBLIC_CERT_WARN_DAYS ? 'expiring' : 'ok'
  return { enabled: true, cert: state, days, notAfter: cert.validTo, static: config.publicCertStatic }
}
