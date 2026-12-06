/**
 * `public/zing.page.json` is written by the page author ahead of publishing and
 * is the only thing that decides what the shell may grant. Parsing is pure so
 * the publish path and the tests see the same rules.
 */
export const MANIFEST_PATH = 'public/zing.page.json'
export const MANIFEST_MAX_BYTES = 4_096
export const NETWORK_MAX_ORIGINS = 10

export type SharedWrite = 'members' | 'owner'

export interface PageManifest {
  title: string
  capabilities: {
    storage?: { sharedWrite: SharedWrite }
    model?: Record<string, never>
    network?: { origins: string[] }
  }
}

export type ManifestResult = { ok: true; manifest: PageManifest } | { ok: false; error: string }

const DEFAULT_TITLE = '网页'
const TITLE_MAX = 80

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
  return (
    h === '::' ||
    h === '::1' ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe8') ||
    h.startsWith('fe9') ||
    h.startsWith('fea') ||
    h.startsWith('feb') ||
    h.startsWith('::ffff:')
  )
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
  if (value === undefined) return {}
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

function parseStorage(value: unknown): { storage?: { sharedWrite: SharedWrite }; error?: string } {
  if (value === undefined) return {}
  if (!plainObject(value)) return { error: 'storage 要是对象' }
  const keys = Object.keys(value)
  if (keys.some((key) => key !== 'sharedWrite')) return { error: `storage 不认识的字段：${keys.filter((key) => key !== 'sharedWrite').join('、')}` }
  const sharedWrite = value.sharedWrite
  if (sharedWrite === undefined) return { storage: { sharedWrite: 'owner' } }
  if (sharedWrite !== 'members' && sharedWrite !== 'owner') return { error: 'storage.sharedWrite 只能是 members 或 owner' }
  return { storage: { sharedWrite } }
}

export function validateManifest(input: unknown): ManifestResult {
  if (!plainObject(input)) return { ok: false, error: '清单要是 JSON 对象' }
  const unknown = Object.keys(input).filter((key) => !['title', 'capabilities'].includes(key))
  if (unknown.length > 0) return { ok: false, error: `不认识的字段：${unknown.join('、')}` }

  let title = DEFAULT_TITLE
  if (input.title !== undefined) {
    if (typeof input.title !== 'string') return { ok: false, error: 'title 要是字符串' }
    title = input.title.trim()
    if (title.length === 0) title = DEFAULT_TITLE
    if (title.length > TITLE_MAX) return { ok: false, error: `title 最多 ${TITLE_MAX} 个字` }
  }

  const capabilities: PageManifest['capabilities'] = {}
  if (input.capabilities !== undefined) {
    if (!plainObject(input.capabilities)) return { ok: false, error: 'capabilities 要是对象' }
    const unknownCaps = Object.keys(input.capabilities).filter((key) => !['storage', 'model', 'network'].includes(key))
    if (unknownCaps.length > 0) return { ok: false, error: `不认识的能力：${unknownCaps.join('、')}` }

    const storage = parseStorage(input.capabilities.storage)
    if (storage.error) return { ok: false, error: storage.error }
    if (storage.storage) capabilities.storage = storage.storage

    const model = input.capabilities.model
    if (model !== undefined) {
      if (!plainObject(model)) return { ok: false, error: 'model 要是对象' }
      if (Object.keys(model).length > 0) return { ok: false, error: 'model 现在没有配置项，写空对象' }
      capabilities.model = {}
    }

    const network = parseNetwork(input.capabilities.network)
    if (network.error) return { ok: false, error: network.error }
    if (network.network) capabilities.network = network.network
  }

  return { ok: true, manifest: { title, capabilities } }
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
