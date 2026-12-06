import { execFile, spawn } from 'node:child_process'
import { resolve4 } from 'node:dns/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

import tencentcloud from 'tencentcloud-sdk-nodejs-dnspod'

import type { ApiConfig } from './config.js'
import { DueTimer } from './due-timer.js'

const run = promisify(execFile)

/** The only records this box may read or write (lego owns its own TXT). */
export function lanNames(config: ApiConfig): string[] {
  return [config.directAppHost, config.directPreviewHost]
}
export const ACCEPTED_TXT = '_acme-challenge.'
export const DNS_TTL = 60
const CHECK_MS = 5 * 60_000
const IP_WATCH_MS = 30_000

export interface DnsRecord {
  id: number
  value: string
}

/** Injected in tests; the real adapter signs through the official SDK. */
export interface DnsApi {
  list(name: string): Promise<DnsRecord[]>
  create(name: string, value: string): Promise<void>
  update(id: number, name: string, value: string): Promise<void>
}

export type SyncState =
  | { kind: 'unconfigured'; reason: string }
  | { kind: 'ok'; localIp: string; dns: Record<string, string[]>; at: number }
  | { kind: 'failed'; localIp: string; dns: Record<string, string[]>; at: number; category: string; reason: string }

/** Throws for anything outside the two LAN names (TXT prefix allowed for logs). */
export function assertLanName(name: string, config: ApiConfig): string {
  const bare = name.replace(/\.$/, '')
  const names = lanNames(config)
  if (names.includes(bare)) return bare
  if (bare.startsWith(ACCEPTED_TXT) && names.some((host) => bare === `${ACCEPTED_TXT}${host}`)) return bare
  throw new Error(`record ${name} is not on the LAN whitelist`)
}

const subdomain = (name: string, domain: string): string => name.slice(0, -domain.length - 1)

export function makeDnsApi(config: ApiConfig): DnsApi {
  const Client = tencentcloud.dnspod.v20210323.Client
  const client = new Client({
    credential: { secretId: config.dnsSecretId, secretKey: config.dnsSecretKey },
    region: '',
    profile: { httpProfile: { endpoint: config.dnsEndpoint, protocol: config.dnsProtocol } },
  })
  const [protocol, endpoint] = splitEndpoint(config.dnsEndpoint, config.dnsProtocol)
  void protocol
  void endpoint
  return {
    async list(name) {
      assertLanName(name, config)
      const response = await client.DescribeRecordList({ Domain: config.dnsDomain, Subdomain: subdomain(name, config.dnsDomain), RecordType: 'A' })
      return (response.RecordList ?? []).map((row) => ({ id: Number(row.RecordId), value: String(row.Value) }))
    },
    async create(name, value) {
      assertLanName(name, config)
      await client.CreateRecord({ Domain: config.dnsDomain, SubDomain: subdomain(name, config.dnsDomain), RecordType: 'A', RecordLine: '默认', Value: value, TTL: DNS_TTL })
    },
    async update(id, name, value) {
      assertLanName(name, config)
      await client.ModifyRecord({ Domain: config.dnsDomain, RecordId: id, SubDomain: subdomain(name, config.dnsDomain), RecordType: 'A', RecordLine: '默认', Value: value, TTL: DNS_TTL })
    },
  }
}

function splitEndpoint(endpoint: string, protocol: string): [string, string] {
  return [protocol, endpoint.replace(/^https?:\/\//, '')]
}

/** LAN address of the default route; interfaces are only a fallback. */
export async function lanAddress(): Promise<string> {
  try {
    const { stdout } = await run('ip', ['route', 'get', '1.1.1.1'], { timeout: 3_000 })
    const match = /\bsrc\s+([0-9.]+)/.exec(stdout)
    if (match?.[1]) return match[1]
  } catch {
    // Fall through to the interface scan.
  }
  for (const list of Object.values(networkInterfaces())) {
    for (const address of list ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address
    }
  }
  throw new Error('没有内网 IPv4 地址')
}

const classify = (error: unknown): { category: string; reason: string } => {
  const text = error instanceof Error ? error.message : String(error)
  if (/AuthFailure|Unauthorized|SecretId/i.test(text)) return { category: 'auth', reason: 'DNS 密钥无效或权限不够' }
  if (/LimitExceeded|RequestLimit/i.test(text)) return { category: 'rate', reason: 'DNS 接口限流' }
  if (/ECONN|ETIMEDOUT|socket|network/i.test(text)) return { category: 'network', reason: '连不上 DNSPod' }
  return { category: 'other', reason: text.slice(0, 200) }
}

/**
 * Keeps two A records pointed at this box. The whitelist lives here, not in a
 * generic DDNS tool, so nothing else in the zone can be touched by accident.
 */
export class LanDns {
  readonly #api: DnsApi | null
  #lookup: (name: string) => Promise<string[]>
  #state: SyncState
  readonly #config: ApiConfig
  readonly #timer = new DueTimer(() => {
    void this.#tick().finally(() => this.#timer.in(CHECK_MS))
  })
  #monitor: ReturnType<typeof spawn> | undefined
  #ipTimer: NodeJS.Timeout | undefined
  #lastIp = ''

  constructor(config: ApiConfig, api?: DnsApi, lookup?: (name: string) => Promise<string[]>) {
    this.#api = api ?? (config.dnsSecretId && config.dnsSecretKey ? makeDnsApi(config) : null)
    this.#config = config
    this.#lookup = lookup ?? (async (name) => resolve4(name).then((rows) => rows as string[]).catch(() => []))
    this.#state = this.#api ? { kind: 'ok', localIp: '', dns: {}, at: 0 } : { kind: 'unconfigured', reason: '未配置 DNS 密钥' }
  }

  get state(): SyncState {
    return this.#state
  }


  async sync(force = false): Promise<void> {
    if (!this.#api) return
    const ip = await lanAddress().catch(() => '')
    if (ip === '' && this.#state.kind === 'ok' && this.#state.localIp !== '') return
    const dns: Record<string, string[]> = {}
    const names = lanNames(this.#config)
    for (const name of names) dns[name] = await this.#lookup(name)
    const wrong = names.filter((name) => dns[name]?.length !== 1 || dns[name][0] !== ip)
    if (wrong.length === 0 && !force) {
      this.#state = { kind: 'ok', localIp: ip, dns, at: Date.now() }
      return
    }
    try {
      for (const name of wrong) {
        const rows = await this.#api.list(name)
        if (rows.length === 0) await this.#api.create(name, ip)
        else for (const row of rows) if (row.value !== ip) await this.#api.update(row.id, name, ip)
      }
      const after: Record<string, string[]> = {}
      for (const name of names) after[name] = await this.#lookup(name)
      this.#state = { kind: 'ok', localIp: ip, dns: after, at: Date.now() }
    } catch (error) {
      const { category, reason } = classify(error)
      this.#state = { kind: 'failed', localIp: ip, dns, at: Date.now(), category, reason }
    }
  }

  async #tick(): Promise<void> {
    const ip = await lanAddress().catch(() => '')
    if (ip !== '' && ip !== this.#lastIp) {
      this.#lastIp = ip
      await this.sync()
      return
    }
    await this.sync()
  }

  start(): void {
    if (!this.#api) return
    void this.#tick()
    this.#timer.in(CHECK_MS)
    // Address changes arrive as netlink events; the timer is only a fallback
    // when the kernel refuses the monitor socket.
    try {
      const monitor = spawn('ip', ['monitor', 'address'], { stdio: ['ignore', 'pipe', 'ignore'] })
      let pending: NodeJS.Timeout | undefined
      monitor.stdout?.on('data', () => {
        clearTimeout(pending)
        pending = setTimeout(() => void this.#tick(), 2_000)
        pending.unref()
      })
      monitor.on('error', () => {
        this.#ipTimer = setInterval(() => void this.#tick(), IP_WATCH_MS)
        this.#ipTimer.unref()
      })
      this.#monitor = monitor
    } catch {
      this.#ipTimer = setInterval(() => void this.#tick(), IP_WATCH_MS)
      this.#ipTimer.unref()
    }
  }

  stop(): void {
    this.#timer.cancel()
    clearInterval(this.#ipTimer)
    this.#monitor?.kill()
  }
}
