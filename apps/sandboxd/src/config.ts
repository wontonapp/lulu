import { readFileSync } from 'node:fs'
import path from 'node:path'

import { DEFAULTS } from '@atelier/sandbox'

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min) return fallback
  return Math.min(value, max)
}

function str(name: string, fallback: string): string {
  const value = process.env[name]
  return value === undefined || value === '' ? fallback : value
}

function csv(name: string, fallback: string[]): string[] {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

export interface SandboxdConfig {
  host: string
  port: number
  key: string
  image: string
  sandboxUid: number
  storageRoot: string
  mirageStateDir: string
  network: string
  /** Namespace for container names and labels; several daemons may share a host. */
  instance: string
  networkSubnet: string
  networkGateway: string
  connectorNetwork: string
  connectorSubnet: string
  connectorGateway: string
  /** LAN address of this box; the self-check hostnames embed it. */
  hostIp: string
  dnsServers: string[]
  runtimes: { L1: string; L2: string }
  limits: {
    maxSandboxes: number
    maxTotalCpu: number
    maxTotalMemoryMb: number
    maxUserSandboxes: number
    maxUserCpu: number
    maxUserMemoryMb: number
    hostReserveMemoryMb: number
    hostMaxLoadRatio: number
  }
  warm: { L1: number; L2: number }
  idlePauseMs: number
  idleDestroyMs: number
  execTimeoutMs: number
  maxOutputBytes: number
  l0NetworkAllow: string[]
  httpProxy: string
  connectorProxy: string
  egressAclDir: string
  egressContainer: string
  sweep: boolean
  searxngUrl: string
}

export function loadConfig(): SandboxdConfig {
  const storageRoot = path.resolve(str('STORAGE_ROOT', path.join(process.cwd(), '.data/storage')))
  const keyFile = str('SANDBOXD_KEY_FILE', path.join(path.dirname(storageRoot), 'sandboxd.key'))
  const network = str('SANDBOX_NETWORK', 'demo-atelier-sandbox-internal')
  const key = readFileSync(keyFile, 'utf8').trim()
  // An empty or tiny key file would otherwise let every request through.
  if (key.length < 16) throw new Error(`sandboxd key in ${keyFile} is empty or shorter than 16 characters`)
  return {
    host: str('SANDBOXD_HOST', '127.0.0.1'),
    port: int('SANDBOXD_PORT', 3022, 1, 65_535),
    key,
    image: str('SANDBOX_IMAGE', 'demo-atelier-sandbox:dev'),
    sandboxUid: int('SANDBOX_UID', 10_001, 1_000, 2_147_483_647),
    storageRoot,
    mirageStateDir: path.resolve(str('MIRAGE_STATE_DIR', path.join(process.cwd(), '.data/mirage'))),
    network,
    // Instances already get their own network; that name doubles as the
    // namespace unless one is set explicitly.
    instance: str('SANDBOX_INSTANCE', network.replace(/^demo-atelier-sandbox-/, '')),
    networkSubnet: str('SANDBOX_NETWORK_SUBNET', '172.30.0.0/24'),
    networkGateway: str('SANDBOX_NETWORK_GATEWAY', '172.30.0.1'),
    connectorNetwork: str('CONNECTOR_NETWORK', 'demo-atelier-connector-internal'),
    connectorSubnet: str('CONNECTOR_NETWORK_SUBNET', '10.202.0.0/24'),
    connectorGateway: str('CONNECTOR_NETWORK_GATEWAY', '10.202.0.1'),
    hostIp: str('ATELIER_HOST_IP', '192.0.2.10'),
    // Public resolvers on purpose when the local file has no list.
    dnsServers: csv('SANDBOX_DNS', ['1.1.1.1', '223.5.5.5']),
    runtimes: { L1: str('SANDBOX_RUNTIME_L1', 'runsc'), L2: str('SANDBOX_RUNTIME_L2', 'kata-runtime') },
    limits: {
      maxSandboxes: int('MAX_SANDBOXES', DEFAULTS.maxSandboxes, 1, 64),
      maxTotalCpu: int('MAX_TOTAL_CPU', DEFAULTS.maxTotalCpu, 1, 128),
      maxTotalMemoryMb: int('MAX_TOTAL_MEM_MB', DEFAULTS.maxTotalMemoryMb, 512, 512 * 1024),
      maxUserSandboxes: int('MAX_USER_SANDBOXES', DEFAULTS.maxUserSandboxes, 1, 64),
      maxUserCpu: int('MAX_USER_CPU', DEFAULTS.maxUserCpu, 1, 128),
      maxUserMemoryMb: int('MAX_USER_MEM_MB', DEFAULTS.maxUserMemoryMb, 256, 512 * 1024),
      hostReserveMemoryMb: int('HOST_RESERVE_MEM_MB', DEFAULTS.hostReserveMemoryMb, 0, 512 * 1024),
      hostMaxLoadRatio: Number(str('HOST_MAX_LOAD_RATIO', String(DEFAULTS.hostMaxLoadRatio))),
    },
    warm: { L1: int('WARM_L1', DEFAULTS.warmL1, 0, 8), L2: int('WARM_L2', DEFAULTS.warmL2, 0, 8) },
    idlePauseMs: int('IDLE_PAUSE_MS', 180_000, 1_000, 86_400_000),
    idleDestroyMs: int('IDLE_DESTROY_MS', 900_000, 2_000, 604_800_000),
    execTimeoutMs: int('EXEC_TIMEOUT_MS', 120_000, 1_000, 3_600_000),
    maxOutputBytes: int('MAX_OUTPUT_BYTES', 1_048_576, 4_096, 64 * 1_048_576),
    l0NetworkAllow: csv('L0_NETWORK_ALLOW', []),
    searxngUrl: str('SEARXNG_URL', 'http://127.0.0.1:3023'),
    httpProxy: str('SANDBOX_HTTP_PROXY', 'http://172.30.0.2:3128'),
    connectorProxy: str('SANDBOX_CONNECTOR_PROXY', 'http://10.202.0.2:3129'),
    egressAclDir: path.resolve(str('EGRESS_ACL_DIR', path.join(process.cwd(), 'data/egress/connector-acl'))),
    egressContainer: str('EGRESS_CONTAINER', 'demo-atelier-egress'),
    sweep: str('SANDBOX_SWEEP', '1') !== '0',
  }
}
