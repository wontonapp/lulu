/**
 * `public/.artifact.json` is written by the page author ahead of publishing and
 * is the only thing that decides what the shell may grant. The capability shape
 * and the db rule grammar follow the Frame/Claude page contract (Open
 * Artifacts `packages/server-sdk/src/frame/access.ts`, Apache-2.0, and its
 * `packages/protocol/src/page-capabilities.ts`), so a page written for Claude
 * Artifacts moves over unchanged. Parsing is pure so the publish path, the
 * cobuild check and the tests see the same rules.
 */
const MANIFEST_MAX_BYTES = 4_096
const NETWORK_MAX_ORIGINS = 10
const RULES_MAX = 64
const SEGMENT = /^[A-Za-z0-9_\-.~:@+]+$/
const USERS = 'data/users'

export type Level = 'view' | 'interact' | 'admin' | 'owner'
export type RuleLevel = Level | 'self'

/** A viewer's level. A logged-in visitor is `interact`; the page owner is `owner`. */
export type Viewer = { id: string; level: Level }

export interface DbRule {
  path: string
  read?: RuleLevel
  write?: RuleLevel
}

export interface Capabilities {
  db?: { rules?: DbRule[] }
  user?: Record<string, unknown>
  sample?: Record<string, unknown>
  artifact?: Record<string, unknown>
  assets?: { upload?: 'interact' | 'admin' }
  downloads?: Record<string, unknown>
  permissions?: Record<string, unknown>
  comments?: Record<string, unknown>
  network?: { origins: string[] }
}

export interface PageManifest {
  title?: string
  /** Fixed ports the page needs on the declared hosts. */
  ports?: number[]
  capabilities: Capabilities
}

export type ManifestResult = { ok: true; manifest: PageManifest } | { ok: false; error: string }

const LEVELS: Readonly<Record<RuleLevel, number>> = { view: 0, interact: 1, admin: 2, owner: 3, self: 4 }
const RULE_LEVELS = new Set<string>(['view', 'interact', 'admin', 'owner', 'self'])

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `level` meets `min`; `self` is met by nobody. */
export function meets(level: Level, min: RuleLevel): boolean {
  return min !== 'self' && LEVELS[level] >= LEVELS[min]
}

const easier = (a: RuleLevel, b: RuleLevel): RuleLevel => (LEVELS[a] <= LEVELS[b] ? a : b)
const harder = (a: RuleLevel, b: RuleLevel): RuleLevel => (LEVELS[a] >= LEVELS[b] ? a : b)

interface RuleLevels {
  read?: RuleLevel
  write?: RuleLevel
}

/** A declaration's db rules, ready to check paths against. */
export interface DbRules {
  /** Rules on a plain path (`''` is the root), by path. */
  plain: ReadonlyMap<string, RuleLevels>
  /** `{self}` rules, by their prefix (`votes` for `votes/{self}`); `data/users` is always one. */
  self: ReadonlyMap<string, RuleLevels>
}

const closed = (): DbRules => ({ plain: new Map([['', { read: 'owner', write: 'owner' }]]), self: new Map([[USERS, {}]]) })

/**
 * Reads `capabilities.db` (`true`, `{}` or `{rules: [...]}`). No rules: the
 * contract defaults (read `view`, write `interact`). Invalid rules fail closed:
 * only the owner reads or writes.
 */
export function compileDbRules(db: unknown): DbRules {
  const rules = plainObject(db) ? db.rules : undefined
  const plain = new Map<string, RuleLevels>()
  const self = new Map<string, RuleLevels>()
  if (rules === undefined || rules === null) {
    self.set(USERS, {})
    return { plain, self }
  }
  if (!Array.isArray(rules) || rules.length > RULES_MAX) return closed()
  for (const raw of rules) {
    if (!plainObject(raw) || typeof raw.path !== 'string') return closed()
    const path = raw.path.replace(/^\/+|\/+$/g, '')
    const segs = path === '' ? [] : path.split('/')
    const selfAt = segs.indexOf('{self}')
    if (selfAt !== -1 && selfAt !== segs.length - 1) return closed()
    const named = selfAt === -1 ? segs : segs.slice(0, -1)
    if (named.some((seg) => !SEGMENT.test(seg) || seg === '.' || seg === '..')) return closed()
    if (selfAt === 0) return closed()
    const levels: RuleLevels = {}
    for (const action of ['read', 'write'] as const) {
      const value = raw[action]
      if (value === undefined) continue
      if (typeof value !== 'string' || !RULE_LEVELS.has(value)) return closed()
      levels[action] = value as RuleLevel
    }
    if (levels.read && levels.write && LEVELS[levels.write] < LEVELS[levels.read]) return closed()
    if (levels.read === 'self' && levels.write !== 'self') return closed()
    const key = named.join('/')
    const into = selfAt === -1 ? plain : self
    if (into.has(key)) return closed()
    into.set(key, levels)
  }
  // `self` goes only on the rule at the prefix of a declared {self} rule, and that rule then sets both levels.
  for (const [key, levels] of plain) {
    const usesSelf = levels.read === 'self' || levels.write === 'self'
    if (usesSelf && (key === '' || !self.has(key))) return closed()
    if (self.has(key) && (!levels.read || !levels.write)) return closed()
  }
  for (const [key, levels] of self) {
    if (levels.read === 'self' || levels.write === 'self') return closed()
    const prefix = plain.get(key)
    if (prefix && (prefix.read === 'self' || prefix.write === 'self') && (!levels.read || !levels.write)) return closed()
  }
  if (!self.has(USERS)) self.set(USERS, {})
  return { plain, self }
}

/** The levels a db path asks of one viewer: to read it and to write it. `self` means nobody. */
export function dbLevels(rules: DbRules, viewerId: string, segs: readonly string[]): { read: RuleLevel; write: RuleLevel } {
  let read: RuleLevel = 'view'
  let write: RuleLevel = 'interact'
  const root = rules.plain.get('')
  if (root) {
    read = root.read ?? read
    write = root.write ?? write
  }
  // Inside someone else's subtree that a rule at its prefix opened, a {self}
  // rule further down no longer makes it private.
  let opened = false
  for (let k = 1; k <= segs.length; k++) {
    const prefix = segs.slice(0, k - 1).join('/')
    const own = rules.self.get(prefix)
    if (own) {
      if (segs[k - 1] === viewerId) {
        read = easier(read, own.read ?? read)
        write = easier(write, own.write ?? write)
      } else if (rules.plain.has(prefix)) {
        opened = true
      } else if (!opened) {
        return { read: 'self', write: 'self' }
      }
    }
    const here = rules.plain.get(segs.slice(0, k).join('/'))
    if (here) {
      read = here.read ?? read
      write = here.write ?? write
    }
  }
  return { read, write: harder(write, read) }
}

export function dbAllows(rules: DbRules, viewer: Viewer, segs: readonly string[], action: 'read' | 'write'): boolean {
  return meets(viewer.level, dbLevels(rules, viewer.id, segs)[action])
}

/** The level uploads ask: `admin`, or `interact` when `capabilities.assets.upload` is `"interact"`. */
export function uploadLevel(assets: unknown): Level {
  return plainObject(assets) && assets.upload === 'interact' ? 'interact' : 'admin'
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  if (parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false
  const [a, b] = parts.map(Number) as [number, number, number, number]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  )
}

function isPrivateIpv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  return h === '::' || h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb') || h.startsWith('::ffff:')
}

/** Hosts a viewer's browser reaches locally, where the page cannot assume anything. */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === '' || host === 'localhost') return true
  if (host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return true
  // A single label (`nas`, `router`) is a LAN name, not a public domain.
  return !host.includes('.') && !host.includes(':')
}

function originError(raw: string): string | null {
  if (raw.includes('*')) return '不能有通配符'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return '不是合法地址'
  }
  if (url.protocol !== 'https:') return '只收 https'
  if (url.username || url.password) return '不能带账号密码'
  if (url.pathname !== '/' || url.search || url.hash) return '只写来源，不写路径'
  if (isLocalHostname(url.hostname)) return `${url.hostname} 是本地地址`
  return null
}

function parseNetwork(value: unknown): { network?: { origins: string[] }; error?: string } {
  if (value === true) return { error: 'network 要写 origins' }
  if (!plainObject(value)) return { error: 'network 要是对象' }
  const keys = Object.keys(value)
  if (keys.some((key) => key !== 'origins')) return { error: `network 不认识的字段：${keys.filter((key) => key !== 'origins').join('、')}` }
  if (!Array.isArray(value.origins)) return { error: 'network.origins 要是数组' }
  if (value.origins.length > NETWORK_MAX_ORIGINS) return { error: `network.origins 最多 ${NETWORK_MAX_ORIGINS} 个` }
  const origins: string[] = []
  for (const item of value.origins) {
    if (typeof item !== 'string') return { error: 'network.origins 只能写字符串' }
    const error = originError(item.trim())
    if (error) return { error: `network.origins 里的 ${item}：${error}` }
    const origin = new URL(item.trim()).origin
    if (!origins.includes(origin)) origins.push(origin)
  }
  if (origins.length === 0) return { error: 'network.origins 不能是空数组' }
  return { network: { origins } }
}

const OBJECT_CAPS = ['user', 'sample', 'artifact', 'downloads', 'permissions', 'comments'] as const

function parseCapabilities(raw: unknown): { capabilities?: Capabilities; error?: string } {
  if (raw === undefined) return { capabilities: {} }
  if (!plainObject(raw)) return { error: 'capabilities 要是对象' }
  const capabilities: Capabilities = {}
  for (const [name, value] of Object.entries(raw)) {
    if (value === false) continue
    if (name === 'user') {
      if (value !== true && !plainObject(value)) return { error: 'user 要是 true 或对象' }
      const scopes = plainObject(value) ? value.scopes : undefined
      if (scopes !== undefined && (!Array.isArray(scopes) || scopes.some((scope) => scope !== 'profile' && scope !== 'email'))) return { error: 'user.scopes 只能是 profile、email' }
      capabilities.user = Array.isArray(scopes) && scopes.length > 0 ? { scopes: scopes as string[] } : {}
      continue
    }
    if (OBJECT_CAPS.includes(name as (typeof OBJECT_CAPS)[number])) {
      if (value !== true && !plainObject(value)) return { error: `${name} 要是 true 或对象` }
      capabilities[name as (typeof OBJECT_CAPS)[number]] = plainObject(value) ? value : {}
      continue
    }
    if (name === 'db') {
      if (value !== true && !plainObject(value)) return { error: 'db 要是 true 或对象' }
      const rules = plainObject(value) ? value.rules : undefined
      if (rules !== undefined && !Array.isArray(rules)) return { error: 'db.rules 要是数组' }
      const problem = compiledProblem(value)
      if (problem) return { error: problem }
      capabilities.db = plainObject(value) && Array.isArray(rules) ? { rules: rules as DbRule[] } : {}
      continue
    }
    if (name === 'assets') {
      if (value !== true && !plainObject(value)) return { error: 'assets 要是 true 或对象' }
      const upload = plainObject(value) ? value.upload : undefined
      if (upload !== undefined && upload !== 'interact' && upload !== 'admin') return { error: 'assets.upload 只能是 interact 或 admin' }
      capabilities.assets = upload === 'interact' ? { upload } : {}
      continue
    }
    if (name === 'network') {
      const network = parseNetwork(value)
      if (network.error) return { error: network.error }
      capabilities.network = network.network
      continue
    }
    // A capability this shell does not serve yet (room, mcp, tts, …) is kept
    // out of the parsed manifest so a page written for Open Artifacts still publishes.
  }
  return { capabilities }
}

/** The first grammar error in `db.rules`, or null. */
function validateRules(rules: unknown[]): string | null {
  for (const [index, raw] of rules.entries()) {
    if (!plainObject(raw) || typeof raw.path !== 'string') return `db.rules[${index}] 要有 path`
    const path = raw.path.replace(/^\/+|\/+$/g, '')
    const segs = path === '' ? [] : path.split('/')
    const selfAt = segs.indexOf('{self}')
    if (selfAt !== -1 && selfAt !== segs.length - 1) return `db.rules[${index}]：{self} 只能放最后`
    const named = selfAt === -1 ? segs : segs.slice(0, -1)
    if (named.some((seg) => !SEGMENT.test(seg) || seg === '.' || seg === '..')) return `db.rules[${index}]：路径不合法`
    if (selfAt === 0) return `db.rules[${index}]：{self} 前面要有前缀`
    for (const action of ['read', 'write'] as const) {
      const value = raw[action]
      if (value !== undefined && (typeof value !== 'string' || !RULE_LEVELS.has(value))) return `db.rules[${index}].${action}：只能是 view、interact、admin、owner、self`
    }
  }
  return null
}

/**
 * The first problem with the whole rule list, or null: grammar, duplicates and
 * the cross-rule `self` combinations. Publishing refuses these instead of
 * storing a declaration that would silently fall closed.
 */
function compiledProblem(db: unknown): string | null {
  const rules = plainObject(db) ? db.rules : undefined
  if (!Array.isArray(rules) || rules.length === 0) return null
  if (rules.length > RULES_MAX) return `db.rules 最多 ${RULES_MAX} 条`
  const grammar = validateRules(rules)
  if (grammar) return grammar
  const plain = new Map<string, RuleLevels>()
  const self = new Map<string, RuleLevels>()
  for (const raw of rules as DbRule[]) {
    const segs = raw.path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
    const selfAt = segs.indexOf('{self}')
    const key = (selfAt === -1 ? segs : segs.slice(0, -1)).join('/')
    const into = selfAt === -1 ? plain : self
    if (into.has(key)) return `db.rules：${raw.path} 写了两次`
    const levels: RuleLevels = {}
    if (raw.read) levels.read = raw.read
    if (raw.write) levels.write = raw.write
    if (levels.read === 'self' && levels.write !== 'self') return 'db.rules：read self 要配 write self'
    if (levels.read && levels.write && LEVELS[levels.write] < LEVELS[levels.read]) return `db.rules：${raw.path} 的 write 不能低于 read`
    into.set(key, levels)
  }
  for (const [key, levels] of plain) {
    const usesSelf = levels.read === 'self' || levels.write === 'self'
    if (usesSelf && (key === '' || !self.has(key))) return 'db.rules：self 只能放在有 {self} 规则的前缀上'
    if (self.has(key) && (!levels.read || !levels.write)) return `db.rules：${key} 旁边有 {self} 规则时 read 和 write 都要写`
  }
  for (const [key, levels] of self) {
    if (levels.read === 'self' || levels.write === 'self') return `db.rules：${key}/{self} 自己不能再写 self`
    const prefix = plain.get(key)
    if (prefix && (prefix.read === 'self' || prefix.write === 'self') && (!levels.read || !levels.write)) return `db.rules：${key} 的 self 规则要和前缀一起写 read 和 write`
  }
  return null
}

export function validateManifest(input: unknown): ManifestResult {
  if (!plainObject(input)) return { ok: false, error: '清单要是 JSON 对象' }

  let title: string | undefined
  if (input.title !== undefined) {
    if (typeof input.title !== 'string') return { ok: false, error: 'title 要是字符串' }
    title = input.title.trim().slice(0, 80) || undefined
  }

  let ports: number[] | undefined
  if (input.ports !== undefined) {
    if (!Array.isArray(input.ports) || input.ports.length > 10) return { ok: false, error: 'ports 要是最多 10 个端口的数组' }
    ports = []
    for (const port of input.ports) {
      if (!Number.isInteger(port) || port < 1 || port > 65_535) return { ok: false, error: '端口要是 1-65535 的整数' }
      if (!ports.includes(port)) ports.push(port)
    }
  }

  const parsed = parseCapabilities(input.capabilities)
  if (parsed.error) return { ok: false, error: parsed.error }
  const capabilities = parsed.capabilities ?? {}
  if (capabilities.db) {
    const problem = compiledProblem(capabilities.db)
    if (problem) return { ok: false, error: problem }
  }

  const manifest: PageManifest = ports ? { ports, capabilities } : { capabilities }
  if (title) manifest.title = title
  return { ok: true, manifest }
}

export function parsePageManifest(text: string): ManifestResult {
  if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES) return { ok: false, error: `清单超过 ${MANIFEST_MAX_BYTES} 字节` }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: '不是合法 JSON' }
  }
  return validateManifest(parsed)
}
