import { createHmac, randomUUID, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Resolver } from 'node:dns/promises'
import { hostname, networkInterfaces } from 'node:os'
import path from 'node:path'

import type { ApiConfig } from './config.js'
import { DueTimer } from './due-timer.js'

const TICKET_TTL_MS = 10 * 60_000
const DNS_MS = 5 * 60_000
const CERT_FILE = 'fullchain.pem'

export interface DirectState {
  /** Both names resolve to this box from a public resolver. */
  dnsOk: boolean
  resolved: { app: string[]; preview: string[] }
  /** A usable certificate pair exists. */
  certOk: boolean
  reason: string | null
  checkedAt: number
}

export interface DirectTicket {
  ticket: string
  expiresAt: string
}

const localAddresses = (): Set<string> => {
  const out = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const address of list ?? []) {
      if (address.family === 'IPv4' && !address.internal) out.add(address.address)
    }
  }
  return out
}

/**
 * The office fast lane. Names resolve to this box's LAN address from outside;
 * only heavy endpoints use them, gated by a short HMAC ticket instead of the
 * host-only session cookie.
 */
export class DirectAccess {
  readonly #config: ApiConfig
  readonly #boxId = createHmac('sha256', 'direct-box').update(hostname()).digest('hex').slice(0, 16)
  readonly #secret: Buffer
  #state: DirectState = { dnsOk: false, resolved: { app: [], preview: [] }, certOk: false, reason: 'not checked', checkedAt: 0 }
  readonly #timer = new DueTimer(() => {
    void this.check().finally(() => this.#timer.in(DNS_MS))
  })
  #checking: Promise<void> | undefined

  constructor(config: ApiConfig) {
    this.#config = config
    this.#secret = createHmac('sha256', config.sessionSecret).update('direct-ticket').digest()
  }

  get box(): string {
    return this.#boxId
  }

  get state(): DirectState {
    return this.#state
  }

  get enabled(): boolean {
    return this.#config.directEnabled && this.#state.certOk && (this.#config.directDnsCheck ? this.#state.dnsOk : true)
  }

  /** Ready means "the frontend may probe"; reason is shown to admins. */
  get ready(): boolean {
    return this.enabled && this.#state.reason === null
  }

  ticket(userId: string, sessionId: string, scope: string): DirectTicket {
    const expiresAt = Date.now() + TICKET_TTL_MS
    const payload = Buffer.from(JSON.stringify({ u: userId, d: sessionId, s: scope, e: expiresAt, n: randomUUID() })).toString('base64url')
    const mac = createHmac('sha256', this.#secret).update(payload).digest('base64url')
    return { ticket: `${payload}.${mac}`, expiresAt: new Date(expiresAt).toISOString() }
  }

  /** Returns the payload when the signature and expiry hold; null otherwise. */
  verify(ticket: string | undefined): { userId: string; sessionId: string; scope: string; expiresAt: number } | null {
    const [payload, mac] = (ticket ?? '').split('.')
    if (!payload || !mac) return null
    const expected = createHmac('sha256', this.#secret).update(payload).digest('base64url')
    if (mac.length !== expected.length || !timingEqual(mac, expected)) return null
    try {
      const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: string; d?: string; s?: string; e?: number }
      if (!value.u || !value.d || !value.s || !value.e || value.e <= Date.now()) return null
      return { userId: value.u, sessionId: value.d, scope: value.s, expiresAt: value.e }
    } catch {
      return null
    }
  }

  async #check(): Promise<void> {
    const local = localAddresses()
    const resolver = new Resolver({ timeout: 3_000, tries: 1 })
    resolver.setServers([this.#config.directDnsServer])
    const resolved = { app: [] as string[], preview: [] as string[] }
    const lookup = async (name: string, into: string[]): Promise<void> => {
      try {
        into.push(...(await resolver.resolve4(name)))
      } catch {
        // Empty list = mismatch below.
      }
    }
    await Promise.all([lookup(this.#config.directAppHost, resolved.app), lookup(this.#config.directPreviewHost, resolved.preview)])
    let certOk = false
    let reason: string | null = null
    try {
      const pem = await readFile(path.join(this.#config.directTlsDir, CERT_FILE), 'utf8')
      const cert = new X509Certificate(pem)
      certOk = Date.parse(cert.validTo) - Date.now() > 24 * 3600_000
      if (!certOk) reason = '直连证书即将过期'
    } catch {
      reason = '直连证书未签发'
    }
    const appOk = resolved.app.length > 0 && resolved.app.every((ip) => local.has(ip))
    const previewOk = resolved.preview.length > 0 && resolved.preview.every((ip) => local.has(ip))
    if (this.#config.directDnsCheck && (!appOk || !previewOk)) reason = '内网专用域名没有解析到本机'
    if (certOk && appOk && previewOk) reason = null
    this.#state = { dnsOk: appOk && previewOk, resolved, certOk, reason, checkedAt: Date.now() }
  }

  /** Coalesces concurrent callers; a check never takes longer than a few seconds. */
  check(): Promise<void> {
    this.#checking ??= this.#check().finally(() => {
      this.#checking = undefined
    })
    return this.#checking
  }

  start(): void {
    if (!this.#config.directEnabled) return
    void this.check()
    this.#timer.in(DNS_MS)
  }

  stop(): void {
    this.#timer.cancel()
  }
}

function timingEqual(a: string, b: string): boolean {
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
