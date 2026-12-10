#!/usr/bin/node
// Keeps the two lan.* A records pointed at this box. Runs as its own user
// unit so the DNSPod key never enters the API sandbox; only the status file
// under data/run is shared with it. A fixed whitelist means nothing else in
// the zone can be touched, even with a valid key.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolve4 } from 'node:dns/promises'
import { networkInterfaces } from 'node:os'
import { dirname } from 'node:path'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

import tencentcloud from 'tencentcloud-sdk-nodejs-dnspod'

const run = promisify(execFile)
const TTL = 60
const CHECK_MS = Number(process.env.LAN_DNS_INTERVAL_MS ?? 5 * 60_000)
const IP_WATCH_MS = 30_000
const ACCEPTED_TXT = '_acme-challenge.'

export function lanNames(env = process.env) {
  return [env.DIRECT_APP_HOST ?? '', env.DIRECT_PREVIEW_HOST ?? ''].filter((name) => name !== '')
}

/** Throws for anything outside the two LAN names (TXT prefix allowed for logs). */
export function assertLanName(name, names) {
  const bare = name.replace(/\.$/, '')
  if (names.includes(bare)) return bare
  if (bare.startsWith(ACCEPTED_TXT) && names.some((host) => bare === `${ACCEPTED_TXT}${host}`)) return bare
  throw new Error(`record ${name} is not on the LAN whitelist`)
}

const subdomain = (name, domain) => name.slice(0, -domain.length - 1)

function makeDnsApi({ domain, endpoint, protocol, secretId, secretKey }) {
  const Client = tencentcloud.dnspod.v20210323.Client
  const client = new Client({
    credential: { secretId, secretKey },
    region: '',
    profile: { httpProfile: { endpoint, protocol } },
  })
  return {
    async list(name) {
      assertLanName(name, lanNames())
      const response = await client.DescribeRecordList({ Domain: domain, Subdomain: subdomain(name, domain), RecordType: 'A' })
      return (response.RecordList ?? []).map((row) => ({ id: Number(row.RecordId), value: String(row.Value) }))
    },
    async create(name, value) {
      assertLanName(name, lanNames())
      await client.CreateRecord({ Domain: domain, SubDomain: subdomain(name, domain), RecordType: 'A', RecordLine: '默认', Value: value, TTL })
    },
    async update(id, name, value) {
      assertLanName(name, lanNames())
      await client.ModifyRecord({ Domain: domain, RecordId: id, SubDomain: subdomain(name, domain), RecordType: 'A', RecordLine: '默认', Value: value, TTL })
    },
  }
}

/** LAN address of the default route; interfaces are only a fallback. */
export async function lanAddress() {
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

const classify = (error) => {
  const text = error instanceof Error ? error.message : String(error)
  if (/AuthFailure|Unauthorized|SecretId/i.test(text)) return { category: 'auth', reason: 'DNS 密钥无效或权限不够' }
  if (/LimitExceeded|RequestLimit/i.test(text)) return { category: 'rate', reason: 'DNS 接口限流' }
  if (/ECONN|ETIMEDOUT|socket|network/i.test(text)) return { category: 'network', reason: '连不上 DNSPod' }
  return { category: 'other', reason: text.slice(0, 200) }
}

/** Writes the status atomically; the unique temp keeps overlapping ticks apart. */
export async function writeState(path, state) {
  if (!path) return
  await mkdir(dirname(path), { recursive: true, mode: 0o755 })
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, `${JSON.stringify(state)}\n`, { mode: 0o644 })
  await rename(temp, path)
}

/** One syncer; `api` and `lookup` are injected in tests. */
export function createSync({ names, statusPath, api, lookup = async (name) => resolve4(name).catch(() => []) }) {
  const state = { kind: 'unconfigured', reason: '未配置 DNS 密钥' }
  let running = false
  const sync = async (force = false) => {
    // netlink events and the fallback timer can land together.
    if (running) return state
    running = true
    try {
      const ip = await lanAddress().catch(() => '')
      if (ip === '' && state.kind === 'ok' && state.localIp !== '') return
      const dns = {}
      for (const name of names) dns[name] = await lookup(name)
      const wrong = names.filter((name) => dns[name]?.length !== 1 || dns[name][0] !== ip)
      if (wrong.length === 0 && !force) {
        Object.assign(state, { kind: 'ok', localIp: ip, dns, at: Date.now() })
        delete state.reason
        delete state.category
      } else {
        try {
          for (const name of wrong) {
            const rows = await api.list(name)
            if (rows.length === 0) await api.create(name, ip)
            else for (const row of rows) if (row.value !== ip) await api.update(row.id, name, ip)
          }
          const after = {}
          for (const name of names) after[name] = await lookup(name)
          Object.assign(state, { kind: 'ok', localIp: ip, dns: after, at: Date.now() })
          delete state.reason
          delete state.category
        } catch (error) {
          const { category, reason } = classify(error)
          Object.assign(state, { kind: 'failed', localIp: ip, dns, at: Date.now(), category, reason })
        }
      }
      await writeState(statusPath, state)
      return state
    } finally {
      running = false
    }
  }
  return sync
}

async function main() {
  const names = lanNames()
  const domain = process.env.DIRECT_DOMAIN ?? ''
  const statusPath = process.env.LAN_DNS_STATUS ?? ''
  const secretId = process.env.TENCENTCLOUD_SECRET_ID ?? ''
  const secretKey = process.env.TENCENTCLOUD_SECRET_KEY ?? ''
  if (names.length !== 2 || domain === '' || statusPath === '') {
    await writeState(statusPath, { kind: 'unconfigured', reason: '缺少 DIRECT_DOMAIN / DIRECT_APP_HOST / DIRECT_PREVIEW_HOST' })
    process.exit(1)
  }
  if (secretId === '' || secretKey === '') {
    await writeState(statusPath, { kind: 'unconfigured', reason: '未配置 DNS 密钥' })
    process.exit(1)
  }
  const scheme = (process.env.DNSPOD_PROTOCOL ?? 'https').replace(/:?\/*$/, '')
  const api = makeDnsApi({
    domain,
    endpoint: process.env.DNSPOD_ENDPOINT ?? 'dnspod.tencentcloudapi.com',
    protocol: `${scheme}://`,
    secretId,
    secretKey,
  })
  const sync = createSync({ names, statusPath, api })
  if (process.env.LAN_DNS_ONCE === '1') {
    const state = await sync()
    process.exit(state.kind === 'ok' ? 0 : 1)
  }
  let lastIp = ''
  let pending
  const tick = async () => {
    const ip = await lanAddress().catch(() => '')
    if (ip !== '' && ip !== lastIp) {
      lastIp = ip
      await sync()
      return
    }
    await sync()
  }
  // Address changes arrive as netlink events; the timer is only a fallback
  // when the kernel refuses the monitor socket.
  let monitor
  let ipTimer
  try {
    monitor = spawn('ip', ['monitor', 'address'], { stdio: ['ignore', 'pipe', 'ignore'] })
    monitor.stdout?.on('data', () => {
      clearTimeout(pending)
      pending = setTimeout(() => void tick(), 2_000)
      pending.unref()
    })
    monitor.on('error', () => {
      ipTimer = setInterval(() => void tick(), IP_WATCH_MS)
      ipTimer.unref()
    })
  } catch {
    ipTimer = setInterval(() => void tick(), IP_WATCH_MS)
    ipTimer.unref()
  }
  await tick()
  setInterval(() => void tick(), CHECK_MS)
  const stop = () => {
    clearInterval(ipTimer)
    monitor?.kill()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
