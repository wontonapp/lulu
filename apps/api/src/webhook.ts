import { lookup as dnsLookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'

/**
 * Outbound webhook guard.
 *
 * Both save-time and send-time resolve the host and reject non-public targets.
 * Sending pins the validated address into the socket lookup so a second DNS
 * answer cannot move the request (rebinding). Redirects are not followed, the
 * timeout is 5 s and the response body is drained, never returned.
 */

const TIMEOUT_MS = 5_000

export type WebhookErrorCode = 'bad_url' | 'unresolvable' | 'private'

export class WebhookError extends Error {
  readonly code: WebhookErrorCode

  constructor(code: WebhookErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface Cidr {
  family: 4 | 6
  value: bigint
  prefix: number
}

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['255.255.255.255', 32],
]

function parseV4(raw: string): bigint | null {
  const parts = raw.split('.')
  if (parts.length !== 4) return null
  let value = 0n
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = (value << 8n) | BigInt(octet)
  }
  return value
}

function parseV6(raw: string): bigint | null {
  let text = raw
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  const zone = text.indexOf('%')
  if (zone >= 0) text = text.slice(0, zone)

  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':')
    if (lastColon < 0) return null
    const v4 = parseV4(text.slice(lastColon + 1))
    if (v4 === null) return null
    text = `${text.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`
  }

  const halves = text.split('::')
  if (halves.length > 2) return null
  const groups = (part: string): number[] | null => {
    if (part === '') return []
    const out: number[] = []
    for (const group of part.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null
      out.push(Number.parseInt(group, 16))
    }
    return out
  }

  let all: number[]
  if (halves.length === 2) {
    const left = groups(halves[0]!)
    const right = groups(halves[1]!)
    if (left === null || right === null) return null
    const fill = 8 - left.length - right.length
    if (fill < 1) return null
    all = [...left, ...Array<number>(fill).fill(0), ...right]
  } else {
    const parsed = groups(text)
    if (parsed === null || parsed.length !== 8) return null
    all = parsed
  }

  let value = 0n
  for (const group of all) value = (value << 16n) | BigInt(group)
  return value
}

/** Parses `10.0.0.0/8` or a bare address; null when malformed. */
export function parseCidr(raw: string): Cidr | null {
  const text = raw.trim()
  if (text === '') return null
  const slash = text.indexOf('/')
  const address = (slash < 0 ? text : text.slice(0, slash)).replace(/^\[|\]$/g, '')
  const family = net.isIP(address)
  if (family === 0) return null
  const rawPrefix = slash < 0 ? '' : text.slice(slash + 1)
  if (slash >= 0 && !/^\d+$/.test(rawPrefix)) return null
  const prefix = slash < 0 ? (family === 4 ? 32 : 128) : Number(rawPrefix)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > (family === 4 ? 32 : 128)) return null
  const value = family === 4 ? parseV4(address) : parseV6(address)
  if (value === null) return null
  return { family: family as 4 | 6, value, prefix }
}

function inCidr(address: bigint, net: Cidr): boolean {
  const width = net.family === 4 ? 32 : 128
  if (net.prefix === 0) return true
  const shift = BigInt(width - net.prefix)
  return address >> shift === net.value >> shift
}

function v4Blocked(value: bigint): boolean {
  return V4_BLOCKED.some(([base, prefix]) => inCidr(value, parseCidr(`${base}/${prefix}`)!))
}

function v6Blocked(value: bigint): boolean {
  // Global unicast only; loopback, ULA, link-local and multicast fail here.
  if (value >> 125n !== 1n) return true
  if (inCidr(value, { family: 6, value: 0x20010db8n << 96n, prefix: 32 })) return true // 2001:db8::/32
  if (inCidr(value, { family: 6, value: 0x20010002n << 96n, prefix: 48 })) return true // 2001:2::/48 benchmarking
  if (inCidr(value, { family: 6, value: 0x20010010n << 96n, prefix: 28 })) return true // 2001:10::/28 ORCHID
  if (inCidr(value, { family: 6, value: 0x3fff0000n << 96n, prefix: 20 })) return true // 3fff::/20 docs
  return false
}

/** `::ffff:a.b.c.d` and IPv4-compatible `::a.b.c.d` unwrap to their IPv4 value. */
function unwrapV4(value: bigint): bigint | undefined {
  const high = value >> 32n
  if (high === 0xffffn) return value & 0xffffffffn
  if (high === 0n) return value & 0xffffffffn
  return undefined
}

/** True only for globally routable unicast addresses. */
export function isPublicAddress(raw: string): boolean {
  const text = raw.replace(/^\[|\]$/g, '').split('%')[0]!
  const family = net.isIP(text)
  if (family === 4) return !v4Blocked(parseV4(text)!)
  if (family === 6) {
    const value = parseV6(text)
    if (value === null) return false
    const v4 = unwrapV4(value)
    if (v4 !== undefined) return !v4Blocked(v4)
    return !v6Blocked(value)
  }
  return false
}

export function allowedBy(address: string, allow: Cidr[]): boolean {
  const text = address.replace(/^\[|\]$/g, '').split('%')[0]!
  const family = net.isIP(text)
  if (family === 4) {
    const value = parseV4(text)!
    return allow.some((entry) => entry.family === 4 && inCidr(value, entry))
  }
  if (family === 6) {
    const value = parseV6(text)!
    if (allow.some((entry) => entry.family === 6 && inCidr(value, entry))) return true
    const v4 = unwrapV4(value)
    return v4 !== undefined && allow.some((entry) => entry.family === 4 && inCidr(v4, entry))
  }
  return false
}

/** Ranges worth flagging when an admin allowlists them. */
const LOCAL_NETS: [cidr: string, kind: string][] = [
  ['127.0.0.0/8', 'loopback'],
  ['::1/128', 'loopback'],
  ['10.0.0.0/8', 'private'],
  ['172.16.0.0/12', 'private'],
  ['192.168.0.0/16', 'private'],
  ['fc00::/7', 'private'],
]

function overlaps(a: Cidr, b: Cidr): boolean {
  if (a.family !== b.family) return false
  return inCidr(a.value, b) || inCidr(b.value, a)
}

/**
 * Lists the loopback/private ranges an allowlist opens up, e.g.
 * `["127.0.0.0/8 (loopback)"]`. Empty when every allowed net is public.
 */
export function localNetsAllowed(allow: Cidr[]): string[] {
  const hits: string[] = []
  for (const [cidr, kind] of LOCAL_NETS) {
    const net = parseCidr(cidr)!
    if (allow.some((entry) => overlaps(entry, net))) hits.push(`${cidr} (${kind})`)
  }
  return hits
}

/** Parses and protocol-checks a webhook URL. */
export function parseWebhookUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new WebhookError('bad_url', '地址格式不对，要以 http:// 或 https:// 开头')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebhookError('bad_url', '地址要以 http:// 或 https:// 开头')
  }
  if (url.hostname === '') throw new WebhookError('bad_url', '地址里没有域名')
  return url
}

/**
 * Resolves the URL host, rejects any non-public answer unless allowlisted and
 * returns the address to pin. `allow` comes from WEBHOOK_ALLOWED_NETS.
 */
export async function resolveWebhook(
  url: URL,
  allow: Cidr[],
): Promise<{ address: string; family: 4 | 6 }> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const literal = net.isIP(host)
  let addresses: { address: string; family: number }[]
  if (literal !== 0) {
    addresses = [{ address: host, family: literal }]
  } else {
    try {
      addresses = await dnsLookup(host, { all: true, verbatim: true })
    } catch {
      throw new WebhookError('unresolvable', '域名解析不了，检查一下地址或网络')
    }
  }
  if (addresses.length === 0) throw new WebhookError('unresolvable', '域名解析不了，检查一下地址或网络')
  for (const answer of addresses) {
    if (!isPublicAddress(answer.address) && !allowedBy(answer.address, allow)) {
      throw new WebhookError(
        'private',
        `这个地址在内网，出于安全不能用作通知地址（${host} → ${answer.address}）`,
      )
    }
  }
  const first = addresses[0]!
  return { address: first.address, family: first.family as 4 | 6 }
}

/** Save-time check: parse, resolve and validate without sending. */
export async function validateWebhook(raw: string, allow: Cidr[]): Promise<void> {
  await resolveWebhook(parseWebhookUrl(raw), allow)
}

/** POST JSON once, to the pinned address, without following redirects. */
export async function sendWebhook(raw: string, payload: unknown, allow: Cidr[]): Promise<void> {
  const url = parseWebhookUrl(raw)
  const target = await resolveWebhook(url, allow)
  const body = Buffer.from(JSON.stringify(payload))
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const transport = url.protocol === 'https:' ? https : http
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const request = transport.request(
    {
      hostname,
      port: url.port === '' ? undefined : Number(url.port),
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': body.length },
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [{ address: target.address, family: target.family }])
        else callback(null, target.address, target.family)
      },
      ...(url.username === ''
        ? {}
        : { auth: `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}` }),
      ...(url.protocol === 'https:' && net.isIP(hostname) === 0 ? { servername: hostname } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
    (response) => {
      response.resume()
      response.on('end', resolve)
      response.on('error', reject)
    },
  )
  request.on('error', reject)
  request.end(body)
  await promise
}
