import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { appEntryOrigins } from './preview-origin.js'
import { parseCidr, type Cidr } from './webhook.js'

export interface Quota {
  maxConcurrentTasks: number
  maxStorageBytes: number
  maxCpu: number
  maxMemoryMb: number
}

export interface GenBackendConfig {
  id: string
  type: 'h3-http'
  url: string
  /** Jobs this backend may hold at once (the GPU runs one at a time). */
  maxConcurrent: number
  /** Human label, e.g. "GPU · clip". */
  label: string
  /** Physical card; image and video share one queue. */
  device: string
  /** Square input size sent to the model; 32-multiple, 768 by default. */
  edge: number
}

/**
 * An OpenAI Images-compatible endpoint. Only the standard fields are typed;
 * vendor knobs (seed, steps) travel through `extra` untouched.
 */
export interface ImageBackendConfig {
  id: string
  type: 'openai-images'
  baseUrl: string
  apiKey?: string
  /** A 0600 file holding the key; read when the backend is made. */
  apiKeyFile?: string
  model?: string
  extra?: Record<string, string | number>
  /** OpenAI Images `size`, e.g. "2048x2048"; omitted means the call width/height. */
  size?: string
  /** Health probe URL when the vendor is behind a gateway without `/health`. */
  healthUrl?: string
  /** Human label, e.g. "GPU · image". */
  label: string
  /** Physical card; image and video share one queue. */
  device: string
  maxConcurrent: number
}

/** One registered official app; the register lands with the plugin route. */
export interface OfficialApp {
  id: string
  name: string
  /** Key the web maps to an icon component. */
  icon: string
  /** Absolute URL or a path on this origin; null when the app has no address yet. */
  url: string | null
  /** Accepted `aud` values; the id is always one of them. */
  audiences: string[]
}

export interface ApiConfig {
  host: string
  port: number
  /** How often an enabled heartbeat may wake; OpenClaw's default is 30 minutes. */
  heartbeatIntervalMinutes: number
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'
  trustProxy: boolean

  /** Fallback for users who did not pick one. */
  defaultTimezone: string
  /** Ops scripts only. Everyone else uses accounts. */
  apiKey: string
  sessionSecret: string
  sessionTtlSeconds: number
  /** Initial admin password if the database has no admin yet. */
  adminPasswordFile?: string

  dataDir: string
  /** Platform default characters; each child directory carries a manifest.json. */
  defaultsDir: string
  /** Platform official potions; same material layout as characters. */
  defaultPotionsDir: string
  /** Set when the caller already knows the material bytes, skipping a scan. */
  defaultsSignature?: string
  storageRoot: string
  dbPath: string
  artifactsDir: string
  previewSecret: string
  /** Preview origin reached from inside a sandbox (host bridge), not the user's browser. */
  previewAgentOrigin: string
  previewPublicOrigin: string
  /** Main app origin from the public internet; links sent outside use it. */
  appPublicOrigin: string
  previewPublicTlsPort: number
  previewHttpPort: number
  previewTtlSeconds: number
  previewMapPath: string
  /** Public internet entry (frp relay, public names, renewal). Off = LAN only. */
  publicEnabled: boolean
  /** Loopback echo URL that reveals the box's own egress IP through the relay. */
  publicEchoUrl: string
  /** Optional host override for that URL (local relay tests). */
  publicEchoResolve: string
  /** Local certificate the echo must present (pinned by fingerprint). */
  echoCertPath: string
  /** Extra trust anchor for the echo probe (private frps CA in testing). */
  echoRootCertPath: string
  /** Shared secret nginx puts on every proxied request; unset = trust nothing. */
  edgeSecret: string
  edgeSecretPath: string
  /** Domain the duplicate session cookies are cleared on. */
  cookieDomain: string
  /** Tests inject no headers; pretend nginx did. */
  testDefaults: boolean
  /** Loopback instance boot: skips mail-like guards but still imports defaults. */
  devEdge: boolean
  /** Loopback-only simulations; production visitors arrive with public IPs. */
  officeLoopback: boolean
  /** Skips the probe entirely; tests and offline boxes set the known value. */
  publicEgressOverride: string
  /** Our own app origins: the only ones allowed to open WebSockets. */
  appOrigins: string[]

  /** Short-lived app tokens: issuer, lifetime, and the register of official apps. */
  appTokenIssuer: string
  appTokenTtlSeconds: number
  officialApps: OfficialApp[]
  /** Office fast lane: LAN-only names, certificate dir, DNS watchdog. */
  directEnabled: boolean
  directAppHost: string
  directPreviewHost: string
  directTlsDir: string
  directDnsCheck: boolean
  directDnsServer: string
  /** Whether the DNS-01 credential file exists; up.sh checks it outside the sandbox. */
  dnsCredPresent: boolean
  publicCertStatic: boolean
  /** HTTP proxy for push services; empty means direct. */
  pushProxy: string

  modelBaseUrl: string
  modelName: string
  modelApiKey: string
  /** Magpie's management key for the gateway at `modelBaseUrl`; empty turns BYOK off. */
  modelAdminKey: string
  /** Proxy every user provider's requests go through; empty means none. */
  modelEgressProxy: string
  /** How much the model thinks before answering; none disables the reasoning stream. */
  modelReasoning: 'none' | 'low' | 'high' | 'max'
  modelTimeoutMs: number
  modelMaxSteps: number
  modelMaxOutputTokens: number
  modelContextWindow: number
  /** Idle time before a finished private chat is mined for memory facts. */
  memoryIdleMs: number
  /** Calls a single page may make on one person's behalf per hour. */
  pageModelPerHour: number

  /** DeepSeek application API; an empty key means no microphone. */
  deepseekBaseUrl: string
  deepseekApiKey: string
  /** Outbound proxy for the API; empty goes direct. */
  deepseekProxy: string
  deepseekTimeoutMs: number
  voiceAsrTimeoutMs: number
  /** Cheapest cleanup model; empty keeps the configured platform model. */
  voicePolishModel: string
  /** Fast model for one-time catalog translations; empty reuses the polish model. */
  connectorDescribeModel: string
  voicePolishTimeoutMs: number
  voiceMaxSeconds: number
  voicePerHour: number
  voiceLivePerHour: number
  voiceLiveConcurrent: number
  /** MIT silk-v3-decoder CLI; only WeChat needs it. */
  silkDecoderPath: string
  /** Allow loopback media URLs (fake iLink bridge in tests/dev). */
  wechatMediaLoopback: boolean
  execUrl: string
  execToken: string
  /** Gotenberg loopback URL for Office/PDF previews. */
  officeUrl: string
  execProbeMs: number
  execLocalFallback: boolean
  toolTimeoutMs: number
  shellMaxOutputBytes: number
  pythonPath: string

  /** AES-256-GCM key for connector tokens; the raw file or its base64 form. */
  connectorsKey: string
  /** Squid include directory for per-container connector ACLs. */
  connectorsAclDir: string
  /** Proxy port connector processes use; only declared domains pass. */
  connectorProxy: string
  sandboxHttpProxy: string
  /** Tests may reach loopback; production only uses the egress proxy. */
  connectorAllowPrivate: boolean
  connectorIdleMs: number
  /** iLink Bot API root; tests point it at a local fake. */
  wechatIlinkBaseUrl: string
  /** Feishu self-built app; empty disables the channel. */
  feishuAppId: string
  feishuAppSecret: string
  /** WeCom smart-bot credentials; empty disables the channel. */
  wecomBotId: string
  wecomBotSecret: string
  /** Public HTTPS origin for the OAuth callback; empty disables OAuth. */
  connectorOauthOrigin: string

  searxngUrl: string
  fetchTimeoutMs: number
  fetchMaxBytes: number

  /** Video backends in dispatch order; empty means no generator is attached. */
  genBackends: GenBackendConfig[]
  /** Image backends in dispatch order; empty means character minting is off. */
  imageBackends: ImageBackendConfig[]
  /** Compare delivered frames against the portrait before accepting a clip. */
  frameGate: boolean
  /** Known bad-example still (with a tail) attached to every vision check. */
  tailControl?: string
  /** Stored clean clips, previews and covers (never served from the source dir). */
  mintMediaDir: string
  ffmpegPath: string
  /** Content-addressed posters and thumbnails; repeated source bytes are not redrawn. */
  mintCacheDir: string
  mintCacheMaxBytes: number
  defaultQuota: Quota
  storageDefaultQuotaBytes: number
  /** Per-caller bytes per UTC day across every upload route. */
  uploadDailyBytes: number
  adminStorageQuotaBytes: number
  maxConcurrentTasks: number
  taskMaxMs: number
  /** How long a SIGTERM may wait for running tasks before they are aborted. */
  drainTimeoutMs: number
  titleMaxChars: number
  /** Task cards one round may dispatch. */
  maxTaskCardsPerRound: number
  /** Task cards the whole account may run at once; more queue. */
  maxRunningTaskCards: number
  cobuildMaxLive: number
  cobuildMaxClaimsPerUser: number
  cobuildMaxContestClaims: number
  cobuildCardTimeoutMin: number
  cobuildMaxChangedLines: number
  cobuildMaxChangedFileLines: number
  cobuildMaxChangedFiles: number
  cobuildMaxAttempts: number
  cobuildSubmissionsPerDay: number
  cobuildNewCardsPerDay: number
  cobuildDiffBytes: number
  cobuildCheckConcurrency: number
  cobuildCheckTimeoutMs: number
  cobuildTestTimeoutMs: number
  cobuildShotTimeoutMs: number
  cobuildPublicBytes: number
  cobuildVoteMinutes: number
  cobuildQuorum: number
  cobuildCardChars: number
  cobuildHallChars: number
  /** Temporary units: 1 point = 1000 tokens until real billing. */
  quotaTokensPerPoint: number
  quotaPresets: { key: string; label: string; total: number; friend: number }[]
  /** Daily per-group cap when the called owner set no rule for that group. */
  defaultGroupPoints: number
  /** Non-public webhook targets admins explicitly allow, e.g. 192.168.0.0/16. */
  webhookAllowedNets: Cidr[]
  /** Extra ranges web_fetch may reach; loopback/link-local stay blocked. */
  fetchAllowedNets: Cidr[]
  maxActiveSchedules: number
  minScheduleIntervalMinutes: number
  maxScheduleRunsPerDay: number
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const
type LogLevel = (typeof LOG_LEVELS)[number]
const REASONING_LEVELS = ['none', 'low', 'high', 'max'] as const
type ReasoningLevel = (typeof REASONING_LEVELS)[number]

function readReasoning(value: string | undefined): ReasoningLevel {
  if (value === undefined || value === '') return 'max'
  if (!REASONING_LEVELS.includes(value as ReasoningLevel)) {
    throw new Error(`MODEL_REASONING must be one of ${REASONING_LEVELS.join(', ')}, got "${value}"`)
  }
  return value as ReasoningLevel
}

function readLogLevel(value: string | undefined): LogLevel {
  return LOG_LEVELS.includes(value as LogLevel) ? (value as LogLevel) : 'info'
}

function readInt(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer in ${min}..${max}, got "${value}"`)
  }
  return parsed
}

function readString(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name]
  return value !== undefined && value !== '' ? value : fallback
}

function readCidrs(name: string, value: string | undefined): Cidr[] {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  return entries.map((entry) => {
    const parsed = parseCidr(entry)
    if (!parsed) throw new Error(`${name} has a bad address or CIDR "${entry}"`)
    return parsed
  })
}

const DEVICE = /^[a-z0-9][a-z0-9_-]{0,40}$/

function readDevice(id: string, value: unknown): string {
  const device = typeof value === 'string' ? value.trim() : ''
  if (device === '') return id
  if (!DEVICE.test(device)) throw new Error(`backend ${id} device must be a short lowercase name`)
  return device
}

function readBackends(value: string | undefined, edge: number): GenBackendConfig[] {
  if (value === undefined || value.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('ZING_GEN_BACKENDS must be a JSON array')
  }
  if (!Array.isArray(parsed)) throw new Error('ZING_GEN_BACKENDS must be a JSON array')
  const seen = new Set<string>()
  return parsed.map((entry) => {
    if (entry === null || typeof entry !== 'object') throw new Error('backend entry must be an object')
    const row = entry as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    const url = typeof row.url === 'string' ? row.url.trim().replace(/\/$/, '') : ''
    if (id === '' || seen.has(id)) throw new Error(`backend id missing or duplicated: "${id}"`)
    if (!/^https?:\/\//.test(url)) throw new Error(`backend ${id} url must be http(s)`)
    if (row.type !== 'h3-http') throw new Error(`backend ${id} has unknown type`)
    const maxConcurrent = typeof row.maxConcurrent === 'number' ? Math.floor(row.maxConcurrent) : 1
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new Error(`backend ${id} maxConcurrent must be >= 1`)
    seen.add(id)
    return { id, type: 'h3-http', url, maxConcurrent, label: typeof row.label === 'string' && row.label !== '' ? row.label : id, device: readDevice(id, row.device), edge }
  })
}

/** `extra` is vendor pass-through: scalar fields only, never nested objects. */
function readImageBackends(value: string | undefined): ImageBackendConfig[] {
  if (value === undefined || value.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('ZING_IMAGE_BACKENDS must be a JSON array')
  }
  if (!Array.isArray(parsed)) throw new Error('ZING_IMAGE_BACKENDS must be a JSON array')
  const seen = new Set<string>()
  return parsed.map((entry) => {
    if (entry === null || typeof entry !== 'object') throw new Error('image backend entry must be an object')
    const row = entry as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    const baseUrl = typeof row.baseUrl === 'string' ? row.baseUrl.trim().replace(/\/$/, '') : typeof row.url === 'string' ? row.url.trim().replace(/\/$/, '') : ''
    if (id === '' || seen.has(id)) throw new Error(`image backend id missing or duplicated: "${id}"`)
    if (!/^https?:\/\//.test(baseUrl)) throw new Error(`image backend ${id} baseUrl must be http(s)`)
    if (row.type !== 'openai-images') throw new Error(`image backend ${id} has unknown type`)
    const extra: Record<string, string | number> = {}
    if (row.extra !== undefined) {
      if (row.extra === null || typeof row.extra !== 'object' || Array.isArray(row.extra)) throw new Error(`image backend ${id} extra must be an object`)
      for (const [key, value] of Object.entries(row.extra as Record<string, unknown>)) {
        if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) extra[key] = value
        else throw new Error(`image backend ${id} extra.${key} must be a string or number`)
      }
    }
    const size = typeof row.size === 'string' ? row.size.trim() : ''
    if (size !== '' && !/^\d{2,5}x\d{2,5}$/.test(size)) throw new Error(`image backend ${id} size must look like 2048x2048`)
    const maxConcurrent = typeof row.maxConcurrent === 'number' ? Math.floor(row.maxConcurrent) : 1
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new Error(`image backend ${id} maxConcurrent must be >= 1`)
    seen.add(id)
    return {
      id,
      type: 'openai-images',
      baseUrl,
      maxConcurrent,
      ...(size !== '' ? { size } : {}),
      label: typeof row.label === 'string' && row.label !== '' ? row.label : id,
      device: readDevice(id, row.device),
      ...(typeof row.apiKey === 'string' && row.apiKey !== '' ? { apiKey: row.apiKey } : {}),
      ...(typeof row.apiKeyFile === 'string' && row.apiKeyFile !== '' ? { apiKeyFile: row.apiKeyFile.trim() } : {}),
      ...(typeof row.healthUrl === 'string' && /^https?:\/\//.test(row.healthUrl) ? { healthUrl: row.healthUrl.trim() } : {}),
      ...(typeof row.model === 'string' && row.model !== '' ? { model: row.model } : {}),
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    }
  })
}

function expandHome(file: string): string {
  return file.startsWith('~/') ? path.join(process.env.HOME ?? '', file.slice(2)) : file
}

function missingConnectorKey(file: string): never {
  throw new Error(`connector key missing or unreadable: ${file}`)
}

/** Reads a secret file once at startup; never logged. */
export function readSecretFile(file: string | undefined): string | undefined {
  if (!file) return undefined
  try {
    const value = readFileSync(expandHome(file), 'utf8').trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

/** Env wins; otherwise one generated secret per data dir survives restarts. */
function persistentSecret(dataDir: string, name: string, envValue: string | undefined): string {
  if (envValue?.trim()) return envValue.trim()
  mkdirSync(dataDir, { recursive: true })
  const file = path.join(dataDir, name)
  const existing = readSecretFile(file)
  if (existing) return existing
  const value = randomBytes(32).toString('base64url')
  writeFileSync(file, value, { mode: 0o600 })
  return value
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const production = env.NODE_ENV === 'production'
  const dev = !production
  const apiKey = env.API_KEY?.trim() ?? ''
  if (production && apiKey.length < 16) throw new Error('API_KEY must be at least 16 characters in production')

  const dataDir = readString(env, 'DATA_DIR', dev ? '.data-dev' : '.data')
  const storageRoot = readString(env, 'STORAGE_ROOT', dev ? '.data-dev/storage' : 'data/storage')
  const sessionSecret = persistentSecret(dataDir, 'session.secret', env.SESSION_SECRET ?? readSecretFile(env.SESSION_SECRET_FILE ?? 'secrets/session.key'))
  const previewSecret = persistentSecret(dataDir, 'preview.secret', env.PREVIEW_SECRET ?? readSecretFile(env.PREVIEW_SECRET_FILE ?? 'secrets/preview.key'))
  // Production reads secrets/connectors.key through up.sh; dev and tests get
  // a per-data-dir key so an existing database stays decryptable. A missing
  // production key must not silently mint a new one: every token would fail.
  const connectorKeyFile = env.CONNECTORS_KEY_FILE ?? 'secrets/connectors.key'
  const connectorKey = readSecretFile(connectorKeyFile) ??
    (production ? missingConnectorKey(connectorKeyFile) : persistentSecret(dataDir, 'connectors.secret', undefined))

  const modelKeyFile = env.MODEL_KEY_FILE ?? '~/.config/atelier/model.key'
  const modelApiKey = env.MODEL_API_KEY ?? readSecretFile(modelKeyFile) ?? ''
  if (production && modelApiKey === '') {
    throw new Error(`model key missing: set MODEL_KEY_FILE or MODEL_API_KEY (looked at ${modelKeyFile})`)
  }
  const modelAdminKeyFile = env.MODEL_ADMIN_KEY_FILE ?? '~/.config/atelier/zing-magpie-admin.key'
  const modelAdminKey = env.MODEL_ADMIN_API_KEY ?? readSecretFile(modelAdminKeyFile) ?? ''
  const modelEgressProxy = env.MAGPIE_EGRESS_URL ?? ''
  if (production && modelAdminKey !== '' && modelEgressProxy === '') {
    throw new Error('MAGPIE_EGRESS_URL missing: providers would fall back to the platform proxy')
  }

  // Voice is optional: no key means the microphone stays hidden.
  const deepseekApiKey = env.DEEPSEEK_API_KEY ?? readSecretFile(env.DEEPSEEK_KEY_FILE ?? 'secrets/deepseek.key') ?? ''

  const maxConcurrent = readInt('MAX_CONCURRENT_TASKS', env.MAX_CONCURRENT_TASKS, 10, 1, 64)
  const videoEdge = readInt('ZING_VIDEO_EDGE', env.ZING_VIDEO_EDGE, 768, 768, 1024)
  if (videoEdge % 32 !== 0) throw new Error('ZING_VIDEO_EDGE must be a multiple of 32')

  if (production && env.CONNECTOR_ALLOW_PRIVATE === '1') throw new Error('CONNECTOR_ALLOW_PRIVATE=1 在生产里会关掉代理和内网拦截，改用默认')
  const splitOrigins = (value: string): string[] =>
    value.split(/[\s,]+/).map((origin) => origin.trim().replace(/\/$/, '')).filter(Boolean)
  const previewPublicOrigin = readString(env, 'PREVIEW_PUBLIC_ORIGIN', 'http://127.0.0.1:3020')
  const appPublicOrigin = readString(env, 'APP_PUBLIC_ORIGIN', '').replace(/\/$/, '')
  const previewHttpPort = readInt('PREVIEW_HTTP_PORT', env.PREVIEW_HTTP_PORT, 3027, 1, 65_535)
  const previewAgentOrigin = readString(env, 'PREVIEW_AGENT_ORIGIN', `http://172.30.0.1:${previewHttpPort}`)
  // App origins come from the same entry list as the preview mapping, so a new
  // entry (the funnel name) is trusted for WebSocket Origin and CSRF at once.
  const appOrigins = splitOrigins(env.APP_ORIGINS ?? [appPublicOrigin, ...appEntryOrigins()].filter(Boolean).join(' '))
  const pushProxy = env.PUSH_PROXY === 'none'
    ? ''
    : readString(env, 'PUSH_PROXY', env.HTTPS_PROXY ?? env.https_proxy ?? 'http://127.0.0.1:7890')
  return {
    host: readString(env, 'HOST', '0.0.0.0'),
    port: readInt('PORT', env.PORT, 3021, 1, 65_535),
    logLevel: readLogLevel(env.LOG_LEVEL),
    trustProxy: env.TRUST_PROXY === '1',

    apiKey: apiKey || 'dev-api-key',
    sessionSecret,
    sessionTtlSeconds: readInt('SESSION_TTL_SECONDS', env.SESSION_TTL_SECONDS, 30 * 86_400, 600, 90 * 86_400),
    ...(env.ATELIER_ADMIN_PASSWORD_FILE === undefined
      ? {}
      : { adminPasswordFile: expandHome(env.ATELIER_ADMIN_PASSWORD_FILE) }),

    dataDir,
    defaultsDir: expandHome(env.ZING_DEFAULTS_DIR ?? '~/.local/share/atelier/defaults/characters'),
    defaultPotionsDir: expandHome(env.ZING_DEFAULT_POTIONS_DIR ?? '~/.local/share/atelier/defaults/potions'),
    storageRoot,
    dbPath: readString(env, 'DB_PATH', path.join(dataDir, 'atelier.db')),
    artifactsDir: readString(env, 'ARTIFACTS_DIR', path.join(dataDir, 'artifacts')),
    previewSecret,
    previewPublicOrigin,
    appPublicOrigin,
    previewAgentOrigin,
    previewPublicTlsPort: readInt('PREVIEW_TLS_PORT', env.PREVIEW_TLS_PORT, 3025, 1, 65_535),
    previewHttpPort,
    previewTtlSeconds: readInt('PREVIEW_TTL_SECONDS', env.PREVIEW_TTL_SECONDS, 3600, 60, 86_400),
    previewMapPath: readString(env, 'PREVIEW_MAP', path.join(dataDir, 'previews.json')),
    publicEnabled: env.PUBLIC_ENABLED === '1',
    publicEchoUrl: readString(env, 'PUBLIC_ECHO_URL', 'https://zing.atelier.test/__zing/whoami'),
    publicEchoResolve: readString(env, 'PUBLIC_ECHO_RESOLVE', ''),
    echoCertPath: readString(env, 'PUBLIC_ECHO_CERT', path.join(dataDir, 'tls/fullchain.pem')),
    echoRootCertPath: readString(env, 'PUBLIC_ECHO_ROOT_CERT', ''),
    edgeSecret: readString(env, 'EDGE_SECRET', ''),
    edgeSecretPath: readString(env, 'EDGE_SECRET_FILE', path.join(dataDir, 'run/edge.key')),
    // Vite proxy and the dev API run without nginx; tests do too.
    testDefaults: env.NODE_ENV === 'test' || env.DEV_EDGE === '1',
    devEdge: env.NODE_ENV !== 'test' && env.DEV_EDGE === '1',
    officeLoopback: env.OFFICE_LOOPBACK === '1',
    publicEgressOverride: readString(env, 'PUBLIC_EGRESS_OVERRIDE', ''),
    appOrigins,
    appTokenIssuer: readString(env, 'APP_TOKEN_ISSUER', 'lulu'),
    appTokenTtlSeconds: readInt('APP_TOKEN_TTL_SECONDS', env.APP_TOKEN_TTL_SECONDS, 600, 60, 3600),
    officialApps: [],
    directEnabled: readString(env, 'DIRECT_ENABLED', '1') !== '0',
    cookieDomain: readString(env, 'COOKIE_DOMAIN', 'atelier.test'),
    directAppHost: readString(env, 'DIRECT_APP_HOST', 'lan.zing.atelier.test'),
    directPreviewHost: readString(env, 'DIRECT_PREVIEW_HOST', 'lan.page.atelier.test'),
    directTlsDir: readString(env, 'DIRECT_TLS_DIR', path.join(dataDir, 'tls-lan')),
    directDnsCheck: readString(env, 'DIRECT_DNS_CHECK', '1') !== '0',
    // Public resolver on purpose: the DNS check must not use the office one.
    directDnsServer: readString(env, 'DIRECT_DNS_SERVER', '119.29.29.29'),
    dnsCredPresent: env.PUBLIC_DNS_CRED_PRESENT === '1',
    publicCertStatic: env.PUBLIC_CERT_STATIC === '1',
    pushProxy,

    modelBaseUrl: readString(env, 'MODEL_BASE_URL', 'http://127.0.0.1:3426/v1'),
    modelName: readString(env, 'MODEL', 'model'),
    modelApiKey,
    modelAdminKey,
    modelEgressProxy,
    modelTimeoutMs: readInt('MODEL_TIMEOUT_MS', env.MODEL_TIMEOUT_MS, 300_000, 5_000, 600_000),
    modelMaxSteps: readInt('MAX_STEPS', env.MAX_STEPS, 300, 1, 600),
    modelMaxOutputTokens: readInt('MODEL_MAX_OUTPUT_TOKENS', env.MODEL_MAX_OUTPUT_TOKENS, 24_576, 256, 65_536),
    modelContextWindow: readInt('MODEL_CONTEXT_WINDOW', env.MODEL_CONTEXT_WINDOW, 131_072, 8_192, 1_048_576),
    memoryIdleMs: readInt('MEMORY_IDLE_MS', env.MEMORY_IDLE_MS, 300_000, 100, 3_600_000),
    pageModelPerHour: readInt('PAGE_MODEL_PER_HOUR', env.PAGE_MODEL_PER_HOUR, 30, 1, 10_000),
    modelReasoning: readReasoning(env.MODEL_REASONING),
    deepseekBaseUrl: readString(env, 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com').replace(/\/$/, ''),
    deepseekApiKey,
    deepseekProxy: env.DEEPSEEK_PROXY ?? pushProxy,
    deepseekTimeoutMs: readInt('DEEPSEEK_TIMEOUT_MS', env.DEEPSEEK_TIMEOUT_MS, 12_000, 100, 120_000),
    voiceAsrTimeoutMs: readInt('VOICE_ASR_TIMEOUT_MS', env.VOICE_ASR_TIMEOUT_MS, 20_000, 1_000, 600_000),
    voicePolishModel: env.VOICE_POLISH_MODEL ?? '',
    connectorDescribeModel: env.CONNECTOR_DESCRIBE_MODEL ?? '',
    voicePolishTimeoutMs: readInt('VOICE_POLISH_TIMEOUT_MS', env.VOICE_POLISH_TIMEOUT_MS, 12_000, 1_000, 120_000),
    voiceMaxSeconds: readInt('VOICE_MAX_SECONDS', env.VOICE_MAX_SECONDS, 240, 5, 240),
    voicePerHour: readInt('VOICE_PER_HOUR', env.VOICE_PER_HOUR, 60, 1, 10_000),
    voiceLivePerHour: readInt('VOICE_LIVE_PER_HOUR', env.VOICE_LIVE_PER_HOUR, 2_400, 1, 20_000),
    voiceLiveConcurrent: readInt('VOICE_LIVE_CONCURRENT', env.VOICE_LIVE_CONCURRENT, 2, 1, 8),
    silkDecoderPath: expandHome(readString(env, 'SILK_DECODER', path.join(import.meta.dirname, '../vendor/silk/decoder'))),
    wechatMediaLoopback: env.WECHAT_MEDIA_LOOPBACK === '1',


    execUrl: readString(env, 'EXEC_URL', 'http://127.0.0.1:3022'),
    officeUrl: readString(env, 'OFFICE_URL', 'http://10.203.0.2:3000'),
    execToken: env.EXEC_TOKEN ?? readSecretFile(env.SANDBOXD_KEY_FILE ?? path.join(import.meta.dirname, '../../../secrets/exec.key')) ?? readSecretFile(path.join(import.meta.dirname, '../../../secrets/sandboxd.key')) ?? '',
    execProbeMs: readInt('EXEC_PROBE_MS', env.EXEC_PROBE_MS, 8_000, 100, 30_000),
    execLocalFallback: env.EXEC_LOCAL_FALLBACK !== '0',
    toolTimeoutMs: readInt('TOOL_TIMEOUT_MS', env.TOOL_TIMEOUT_MS, 150_000, 5_000, 600_000),
    shellMaxOutputBytes: readInt('SHELL_MAX_OUTPUT_BYTES', env.SHELL_MAX_OUTPUT_BYTES, 512 * 1024, 4_096, 8 * 1024 * 1024),
    pythonPath: readString(env, 'PYTHON_PATH', 'python3'),

    connectorsKey: connectorKey,
    connectorsAclDir: readString(env, 'CONNECTORS_ACL_DIR', path.join(dataDir, 'egress/connector-acl')),
    connectorProxy: readString(env, 'SANDBOX_CONNECTOR_PROXY', 'http://10.202.0.2:3129'),
    sandboxHttpProxy: readString(env, 'SANDBOX_HTTP_PROXY', 'http://172.30.0.2:3128'),
    connectorAllowPrivate: env.CONNECTOR_ALLOW_PRIVATE === '1' || (env.CONNECTOR_ALLOW_PRIVATE !== '0' && !production),
    connectorIdleMs: readInt('CONNECTOR_IDLE_MS', env.CONNECTOR_IDLE_MS, 300_000, 10_000, 3_600_000),
    wechatIlinkBaseUrl: readString(env, 'WECHAT_ILINK_BASE_URL', 'https://ilinkai.weixin.qq.com').replace(/\/$/, ''),
    feishuAppId: readString(env, 'FEISHU_APP_ID', ''),
    feishuAppSecret: readString(env, 'FEISHU_APP_SECRET', ''),
    wecomBotId: readString(env, 'WECOM_BOT_ID', ''),
    wecomBotSecret: readString(env, 'WECOM_BOT_SECRET', ''),
    connectorOauthOrigin: readString(env, 'CONNECTOR_OAUTH_ORIGIN', ''),

    searxngUrl: readString(env, 'SEARXNG_URL', 'http://127.0.0.1:3023'),
    fetchTimeoutMs: readInt('FETCH_TIMEOUT_MS', env.FETCH_TIMEOUT_MS, 20_000, 1_000, 120_000),
    fetchMaxBytes: readInt('FETCH_MAX_BYTES', env.FETCH_MAX_BYTES, 3 * 1024 * 1024, 65_536, 16 * 1024 * 1024),

    genBackends: readBackends(env.ZING_GEN_BACKENDS, videoEdge),
    frameGate: env.ZING_FRAME_GATE !== '0',
    ...(env.ZING_TAIL_CONTROL ? { tailControl: expandHome(env.ZING_TAIL_CONTROL) } : {}),
    imageBackends: readImageBackends(env.ZING_IMAGE_BACKENDS),
    mintMediaDir: readString(env, 'MINT_MEDIA_DIR', path.join(dataDir, 'mint')),
    ffmpegPath: readString(env, 'FFMPEG_PATH', 'ffmpeg'),
    mintCacheDir: readString(env, 'MINT_MEDIA_CACHE', path.join(dataDir, 'mint-cache')),
    mintCacheMaxBytes: Number(readString(env, 'MINT_MEDIA_CACHE_MAX_BYTES', String(256 * 1024 * 1024))),

    defaultQuota: {
      maxConcurrentTasks: maxConcurrent,
      maxStorageBytes: readInt('USER_STORAGE_QUOTA_BYTES', env.USER_STORAGE_QUOTA_BYTES, 20 * 1024 ** 3, 1024 ** 2, 1024 ** 5),
      maxCpu: readInt('USER_MAX_CPU', env.USER_MAX_CPU, 4, 1, 64),
      maxMemoryMb: readInt('USER_MAX_MEMORY_MB', env.USER_MAX_MEMORY_MB, 4_096, 256, 65_536),
    },
    storageDefaultQuotaBytes: readInt('STORAGE_DEFAULT_QUOTA_BYTES', env.STORAGE_DEFAULT_QUOTA_BYTES, 20 * 1024 ** 3, 1024 ** 2, 1024 ** 5),
    adminStorageQuotaBytes: readInt('ADMIN_STORAGE_QUOTA_BYTES', env.ADMIN_STORAGE_QUOTA_BYTES, 100 * 1024 ** 3, 1024 ** 2, 1024 ** 5),
    uploadDailyBytes: readInt('UPLOAD_DAILY_BYTES', env.UPLOAD_DAILY_BYTES, 2 * 1024 ** 3, 1024 ** 2, 1024 ** 5),
    maxConcurrentTasks: maxConcurrent,
    taskMaxMs: readInt('TASK_MAX_MS', env.TASK_MAX_MS, 3_600_000, 60_000, 24 * 3_600_000),
    drainTimeoutMs: readInt('DRAIN_TIMEOUT_MS', env.DRAIN_TIMEOUT_MS, 10 * 60_000, 1_000, 3_600_000),
    titleMaxChars: readInt('TITLE_MAX_CHARS', env.TITLE_MAX_CHARS, 80, 10, 200),
    maxTaskCardsPerRound: readInt('MAX_TASK_CARDS_PER_ROUND', env.MAX_TASK_CARDS_PER_ROUND, 3, 1, 10),
    maxRunningTaskCards: readInt('MAX_RUNNING_TASK_CARDS', env.MAX_RUNNING_TASK_CARDS, 5, 1, 50),
    cobuildMaxLive: readInt('COBUILD_MAX_LIVE', env.CO_BUILD_MAX_LIVE, 3, 1, 10),
    cobuildMaxClaimsPerUser: readInt('COBUILD_MAX_CLAIMS_PER_USER', env.CO_BUILD_MAX_CLAIMS_PER_USER, 3, 1, 20),
    cobuildMaxContestClaims: readInt('COBUILD_MAX_CONTEST_CLAIMS', env.CO_BUILD_MAX_CONTEST_CLAIMS, 5, 1, 20),
    cobuildCardTimeoutMin: readInt('COBUILD_CARD_TIMEOUT_MIN', env.CO_BUILD_CARD_TIMEOUT_MIN, 120, 5, 10_080),
    cobuildMaxChangedLines: readInt('COBUILD_MAX_CHANGED_LINES', env.CO_BUILD_MAX_CHANGED_LINES, 300, 10, 10_000),
    cobuildMaxChangedFileLines: readInt('COBUILD_MAX_CHANGED_FILE_LINES', env.CO_BUILD_MAX_CHANGED_FILE_LINES, 150, 10, 10_000),
    cobuildMaxChangedFiles: readInt('COBUILD_MAX_CHANGED_FILES', env.CO_BUILD_MAX_CHANGED_FILES, 20, 1, 200),
    cobuildMaxAttempts: readInt('COBUILD_MAX_ATTEMPTS', env.CO_BUILD_MAX_ATTEMPTS, 3, 1, 20),
    cobuildSubmissionsPerDay: readInt('COBUILD_SUBMISSIONS_PER_DAY', env.CO_BUILD_SUBMISSIONS_PER_DAY, 8, 1, 100),
    cobuildNewCardsPerDay: readInt('COBUILD_NEW_CARDS_PER_DAY', env.CO_BUILD_NEW_CARDS_PER_DAY, 5, 1, 100),
    cobuildDiffBytes: readInt('COBUILD_DIFF_BYTES', env.CO_BUILD_DIFF_BYTES, 65_536, 1_024, 1_048_576),
    cobuildCheckConcurrency: readInt('COBUILD_CHECK_CONCURRENCY', env.CO_BUILD_CHECK_CONCURRENCY, 2, 1, 10),
    cobuildCheckTimeoutMs: readInt('COBUILD_CHECK_TIMEOUT_MS', env.CO_BUILD_CHECK_TIMEOUT_MS, 150_000, 1_000, 600_000),
    cobuildTestTimeoutMs: readInt('COBUILD_TEST_TIMEOUT_MS', env.CO_BUILD_TEST_TIMEOUT_MS, 60_000, 1_000, 300_000),
    cobuildShotTimeoutMs: readInt('COBUILD_SHOT_TIMEOUT_MS', env.CO_BUILD_SHOT_TIMEOUT_MS, 90_000, 1_000, 300_000),
    cobuildPublicBytes: readInt('COBUILD_PUBLIC_BYTES', env.CO_BUILD_PUBLIC_BYTES, 32 * 1024 * 1024, 1_024, 200 * 1024 * 1024),
    cobuildVoteMinutes: readInt('COBUILD_VOTE_MINUTES', env.CO_BUILD_VOTE_MINUTES, 120, 1, 10_080),
    cobuildQuorum: readInt('COBUILD_QUORUM', env.CO_BUILD_QUORUM, 5, 1, 100),
    cobuildCardChars: readInt('COBUILD_CARD_CHARS', env.CO_BUILD_CARD_CHARS, 1_500, 100, 8_000),
    cobuildHallChars: readInt('COBUILD_HALL_CHARS', env.CO_BUILD_HALL_CHARS, 60, 10, 200),
    quotaTokensPerPoint: readInt('QUOTA_TOKENS_PER_POINT', env.QUOTA_TOKENS_PER_POINT, 1_000, 1, 1_000_000),
    quotaPresets: [
      { key: 'easy', label: '省心', total: 800, friend: 80 },
      { key: 'daily', label: '日常', total: 2_500, friend: 250 },
      { key: 'loose', label: '宽松', total: 6_000, friend: 600 },
    ],
    defaultGroupPoints: readInt('GROUP_DAILY_POINTS', env.GROUP_DAILY_POINTS, 200, 1, 10_000),

    webhookAllowedNets: readCidrs('WEBHOOK_ALLOWED_NETS', env.WEBHOOK_ALLOWED_NETS),
    fetchAllowedNets: readCidrs('FETCH_ALLOWED_NETS', env.FETCH_ALLOWED_NETS),
    maxActiveSchedules: readInt('MAX_ACTIVE_SCHEDULES', env.MAX_ACTIVE_SCHEDULES, 10, 1, 1_000),
    minScheduleIntervalMinutes: readInt('MIN_SCHEDULE_INTERVAL_MINUTES', env.MIN_SCHEDULE_INTERVAL_MINUTES, 15, 1, 1_440),
    maxScheduleRunsPerDay: readInt('MAX_SCHEDULE_RUNS_PER_DAY', env.MAX_SCHEDULE_RUNS_PER_DAY, 30, 1, 10_000),
    heartbeatIntervalMinutes: readInt('HEARTBEAT_INTERVAL_MINUTES', env.HEARTBEAT_INTERVAL_MINUTES, 30, 1, 1_440),
    defaultTimezone: readString(env, 'DEFAULT_TIMEZONE', 'Asia/Shanghai'),
  }
}

export function taskWallMs(config: ApiConfig): number {
  return Math.max(1_000, Math.min(config.toolTimeoutMs, config.modelTimeoutMs - 15_000))
}
