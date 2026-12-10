/**
 * Shell side of the page bridge. Only messages from this exact iframe and with
 * the nonce minted for this load are accepted. The bridge never holds page data
 * itself; the callbacks carry it to the API, which checks every rule again.
 */
import { randomId } from '@/lib/random-id'
import { avatarOf, colorOf } from './avatar'
import { checkDownload, downloadType } from './downloads'
import type { Grant, PageCapabilities, PageViewer } from './data'

export type GrantCapability = 'sample' | 'network'

interface Call {
  cap: string
  method: string
  args?: Record<string, unknown>
}

export interface SampleDelta {
  text: string
  delta: string
}

export interface SampleAnswer {
  text: string
  truncated: boolean
  modelTierApplied?: string
}

export interface BridgeApi {
  db: {
    get: (path: string) => Promise<{ exists: boolean; data?: unknown }>
    set: (path: string, data: unknown, merge: boolean) => Promise<void>
    add: (path: string, data: unknown) => Promise<string>
    remove: (path: string) => Promise<void>
    acquire: (path: string, holder: string, ttlMs: number | undefined, data: unknown) => Promise<unknown>
    query: (path: string, spec: unknown) => Promise<{ id: string; data: unknown }[]>
  }
  subscribe: (stream: string, sub: string, kind: string, path: string, spec: unknown) => Promise<void>
  unsubscribe: (stream: string, sub: string) => Promise<void>
  sample: (id: string, input: unknown, system: string | undefined, format: string | undefined, onDelta: (text: string, delta: string) => void) => Promise<SampleAnswer>
  sampleCancel: (id: string) => void
  sampleLimits: () => Promise<unknown>
  profiles: (ids: string[]) => Promise<Record<string, unknown>>
  userSearch: (q: string) => Promise<unknown[]>
  assetUpload: (body: { name?: string; type?: string; data: string }) => Promise<unknown>
  assetList: () => Promise<unknown>
  assetRemove: (ref: string) => Promise<unknown>
  publish: (html: string, version: number) => Promise<{ version: string }>
  saveDownload: (file: { filename: string; kind: string; text?: string; value?: unknown; b64?: string; type?: string; request?: string }) => Promise<{ status: 'saved' | 'delivered' }>
  grant: (capability: GrantCapability) => Promise<boolean>
  manage: () => Promise<void>
}

export interface BridgeOptions {
  window: Window
  iframe: HTMLIFrameElement
  nonce: string
  pageId: string
  pageVersion: number
  declared: () => PageCapabilities
  viewer: () => PageViewer
  me: () => { id: string; name: string }
  grants: () => Grant[]
  readOnly?: () => boolean
  onArtifact: () => void
  api: BridgeApi
  onUse?: (name: string, granted: boolean) => void
}

interface Message {
  __claude?: number
  nonce?: string
  id?: string
  op?: string
  name?: string
  input?: string
  system?: string
  format?: string
  cap?: string
  method?: string
  args?: Record<string, unknown>
}

interface DbEvent {
  sub?: string
  kind?: string
  path?: string
  exists?: boolean
  data?: unknown
  docs?: unknown
  error?: { code: string; message: string }
}

const DECLARED: Record<string, keyof PageCapabilities> = { db: 'db', user: 'user', sample: 'sample', artifact: 'artifact', assets: 'assets', downloads: 'downloads', permissions: 'permissions', comments: 'comments', network: 'network' }

function reply(target: Window, nonce: string, id: string, ok: boolean, body: { value?: unknown; error?: { code: string; message: string } }): void {
  target.postMessage({ __claude: 1, nonce, id, ok, ...body }, '*')
}

export function newNonce(): string {
  return randomId()
}

/** The page's own URL: the nonce, its version (for publish conflicts) and the page id (for `artifact.id`). */
export function bridgeUrl(src: string, nonce: string, version: number, pageId: string): string {
  const url = new URL(src)
  url.searchParams.set('__claude', nonce)
  url.searchParams.set('__claude_ver', String(version))
  url.searchParams.set('__claude_page', pageId)
  return url.toString()
}

export function createPageBridge(options: BridgeOptions): () => void {
  const { window: win, iframe, nonce, api } = options
  const viewerNow = (): PageViewer => (options.readOnly?.() ? { ...options.viewer(), canEdit: false } : options.viewer())
  const readOnlyNow = (): boolean => Boolean(options.readOnly?.())
  const targets = new Map<string, Window>()
  const activeSubs = new Map<string, { kind: string; path: string; spec: unknown }>()
  let stream: EventSource | null = null
  let streamId = ''
  let streaming = false

  const granted = (capability: string): boolean => viewerNow().isOwner || options.grants().some((grant) => grant.capability === capability)
  const declaredCap = (name: string): boolean => (DECLARED[name] ? Boolean(options.declared()[DECLARED[name]]) : false)

  function openStream(): void {
    if (stream || typeof EventSource === 'undefined') return
    stream = new EventSource(`/api/pages/${encodeURIComponent(options.pageId)}/stream?t=${encodeURIComponent(nonce)}`)
    stream.addEventListener('hello', (event) => {
      streamId = (JSON.parse((event as MessageEvent).data) as { stream: string }).stream
      streaming = true
      for (const [sub, item] of activeSubs) {
        void api.subscribe(streamId, sub, item.kind, item.path, item.spec).catch((error: { code?: string; message?: string }) => {
          targets.get(sub)?.postMessage({ __claude: 1, nonce, event: 'db', sub, error: { code: error.code ?? 'unavailable', message: error.message ?? '订阅没建上' } }, '*')
        })
      }
    })
    stream.addEventListener('db', (event) => {
      const data = JSON.parse((event as MessageEvent).data) as DbEvent
      const target = data.sub ? targets.get(data.sub) : undefined
      target?.postMessage({ __claude: 1, nonce, event: 'db', ...data }, '*')
    })
    stream.addEventListener('artifact', (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { version: number }
      options.onArtifact()
    })
    stream.onerror = () => {
      // EventSource reconnects itself; a closed hello stays pending until then.
    }
  }

  async function callSample(message: Message, target: Window, id: string): Promise<void> {
    const declared = options.declared()
    if (readOnlyNow()) throw { code: 'not_granted', message: '旧版只读' }
    if (!declared.sample) throw { code: 'not_declared', message: '这个网页没有声明 sample' }
    if (!granted('sample')) {
      if (!(await api.grant('sample'))) throw { code: 'not_granted', message: '没允许用模型' }
    }
    const answer = await api.sample(
      id,
      message.input,
      typeof message.system === 'string' ? message.system : undefined,
      typeof message.format === 'string' ? message.format : undefined,
      (text, delta) => target.postMessage({ __claude: 1, nonce, id, event: 'progress', text, delta }, '*'),
    )
    reply(target, nonce, id, true, { value: answer })
  }

  async function onCall(message: Message, target: Window, id: string): Promise<void> {
    const declared = options.declared()
    const viewer = viewerNow()
    const readOnly = readOnlyNow()
    const cap = String(message.cap ?? '')
    const method = String(message.method ?? '')
    const args = message.args ?? {}
    if (cap === 'db') {
      if (!declared.db) throw { code: 'not_declared', message: '这个网页没有声明 db' }
      if (readOnly && (method === 'set' || method === 'update' || method === 'delete' || method === 'add' || method === 'acquire')) {
        throw { code: 'invalid_argument', message: '旧版只读' }
      }
      if (method === 'get') return void reply(target, nonce, id, true, { value: await api.db.get(String(args.path ?? '')) })
      if (method === 'set' || method === 'update') {
        await api.db.set(String(args.path ?? ''), args.data, method === 'update')
        return void reply(target, nonce, id, true, { value: null })
      }
      if (method === 'delete') {
        await api.db.remove(String(args.path ?? ''))
        return void reply(target, nonce, id, true, { value: null })
      }
      if (method === 'add') return void reply(target, nonce, id, true, { value: { path: await api.db.add(String(args.path ?? ''), args.data) } })
      if (method === 'acquire') return void reply(target, nonce, id, true, { value: await api.db.acquire(String(args.path ?? ''), String(args.holder ?? ''), typeof args.ttlMs === 'number' ? args.ttlMs : undefined, args.data) })
      if (method === 'query') return void reply(target, nonce, id, true, { value: { docs: await api.db.query(String(args.path ?? ''), args.spec) } })
      if (method === 'subscribe') {
        const sub = String(args.sub ?? '')
        targets.set(sub, target)
        const item = { kind: String(args.kind ?? ''), path: String(args.path ?? ''), spec: args.spec }
        activeSubs.set(sub, item)
        if (streaming) await api.subscribe(streamId, sub, item.kind, item.path, item.spec)
        return void reply(target, nonce, id, true, { value: null })
      }
      if (method === 'unsubscribe') {
        const sub = String(args.sub ?? '')
        targets.delete(sub)
        activeSubs.delete(sub)
        if (streamId) void api.unsubscribe(streamId, sub).catch(() => undefined)
        return void reply(target, nonce, id, true, { value: null })
      }
      throw { code: 'invalid_input', message: `不认识的 db 操作 ${method}` }
    }
    if (cap === 'sample') {
      if (method === 'cancel') {
        api.sampleCancel(String(args.id ?? ''))
        return
      }
      if (method === 'limits') return void reply(target, nonce, id, true, { value: await api.sampleLimits() })
      throw { code: 'invalid_input', message: `不认识的 sample 操作 ${method}` }
    }
    if (cap === 'user') {
      const profile = declared.userScopes.includes('profile')
      const name = profile ? options.me().name : ''
      const color = colorOf(viewer.id)
      const meBase = { id: declared.user ? viewer.id : null, name, avatarUrl: avatarOf(name, viewer.id), color, email: null as string | null, isOwner: viewer.isOwner, canEdit: viewer.canEdit }
      if (method === 'id') return void reply(target, nonce, id, true, { value: declared.user ? viewer.id : null })
      if (method === 'isOwner') return void reply(target, nonce, id, true, { value: viewer.isOwner })
      if (method === 'canEdit') return void reply(target, nonce, id, true, { value: viewer.canEdit })
      if (method === 'can') {
        const asked = String(args.capability ?? '')
        const value = asked === 'files.write' || asked === 'assets.write' ? viewer.canEdit : asked === 'data.write' ? !readOnly && viewer.level !== 'view' : asked === 'people.add' ? null : false
        return void reply(target, nonce, id, true, { value })
      }
      if (method === 'me') {
        const email = declared.userScopes.includes('email') && declared.user
          ? ((await api.profiles([viewer.id]))[viewer.id] as { email?: string | null } | undefined)?.email ?? null
          : null
        return void reply(target, nonce, id, true, { value: { ...meBase, email } })
      }
      if (method === 'name') return void reply(target, nonce, id, true, { value: name })
      if (method === 'avatarUrl') return void reply(target, nonce, id, true, { value: declared.user ? avatarOf(name, viewer.id) : null })
      if (method === 'email') {
        const email = declared.userScopes.includes('email') && declared.user
          ? ((await api.profiles([viewer.id]))[viewer.id] as { email?: string | null } | undefined)?.email ?? null
          : null
        return void reply(target, nonce, id, true, { value: email })
      }
      if (method === 'profiles') {
        const ids = Array.isArray(args.ids) ? args.ids.map(String) : [String(args.ids ?? '')]
        return void reply(target, nonce, id, true, { value: await api.profiles(ids) })
      }
      if (method === 'search') {
        if (!profile) return void reply(target, nonce, id, true, { value: [] })
        return void reply(target, nonce, id, true, { value: await api.userSearch(String(args.q ?? '')) })
      }
      return void reply(target, nonce, id, true, { value: null })
    }
    if (cap === 'artifact') {
      if (method === 'publish') {
        if (!declared.artifact) throw { code: 'not_declared', message: '这个网页没有声明 artifact' }
        if (!declared.artifactPublish) throw { code: 'not_granted', message: '网页声明了 publish: false' }
        if (readOnly) throw { code: 'not_granted', message: '旧版只读' }
        if (!viewer.canEdit) throw { code: 'not_writer', message: '只有作者能发布' }
        const published = await api.publish(String(args.html ?? ''), Number(args.version))
        return void reply(target, nonce, id, true, { value: published })
      }
      throw { code: 'invalid_input', message: `不认识的 artifact 操作 ${method}` }
    }
    if (cap === 'assets') {
      if (readOnly) throw { code: 'not_granted', message: '旧版只读' }
      if (!declared.assets) throw { code: 'not_declared', message: '这个网页没有声明 assets' }
      if (!viewer.canEdit && declared.assetsUpload !== 'interact') throw { code: 'not_granted', message: '这个访客不能传素材' }
      if (method === 'upload') return void reply(target, nonce, id, true, { value: await api.assetUpload(args as { name?: string; type?: string; data: string }) })
      if (method === 'list') return void reply(target, nonce, id, true, { value: await api.assetList() })
      if (method === 'delete') return void reply(target, nonce, id, true, { value: await api.assetRemove(String(args.ref ?? '')) })
      throw { code: 'invalid_input', message: `不认识的 assets 操作 ${method}` }
    }
    if (cap === 'downloads') {
      if (method !== 'save') throw { code: 'invalid_request', message: `不认识的 downloads 操作 ${method}` }
      if (!declared.downloads) throw { code: 'not_declared', message: '这个网页没有声明 downloads' }
      const file = checkDownload(args.filename)
      const b64 = typeof args.b64 === 'string' ? args.b64 : undefined
      const size = b64 ? Math.floor((b64.length * 3) / 4) : typeof args.text === 'string' ? new Blob([args.text]).size : new Blob([JSON.stringify(args.value)]).size
      if (size > 200 * 1024 * 1024) throw { code: 'too_large', message: '文件超过 200 MB' }
      const data = { filename: file.name, kind: String(args.kind ?? 'text'), text: typeof args.text === 'string' ? args.text : undefined, value: args.value, b64, type: downloadType(file.name), request: typeof args.request === 'string' ? args.request : undefined }
      return void reply(target, nonce, id, true, { value: await api.saveDownload(data) })
    }
    if (cap === 'permissions') {
      if (method === 'manage') {
        await api.manage()
        return void reply(target, nonce, id, true, { value: null })
      }
      const stateOf = (name: string): string => {
        if (name === 'permissions') return 'granted'
        if (name === 'artifact' || name === 'db' || name === 'user' || name === 'downloads') return declaredCap(name) ? 'granted' : 'unavailable'
        if (name === 'assets') return declared.assets && (viewer.canEdit || declared.assetsUpload === 'interact') ? 'granted' : 'unavailable'
        if (name === 'comments') return declared.comments ? 'granted' : 'unavailable'
        if (name !== 'sample' && name !== 'network') return 'unavailable'
        if (!declaredCap(name)) return 'unavailable'
        return granted(name) ? 'granted' : 'prompt'
      }
      const states = (): Record<string, string> => {
        const out: Record<string, string> = {}
        for (const name of Object.keys(DECLARED)) {
          const state = stateOf(name)
          if (state !== 'unavailable') out[name] = state
        }
        return out
      }
      if (method === 'state') {
        if (typeof args.name === 'string') return void reply(target, nonce, id, true, { value: stateOf(args.name) })
        return void reply(target, nonce, id, true, { value: states() })
      }
      if (method === 'request') {
        const names = Array.isArray(args.names) ? args.names.map(String) : Object.keys(states()).filter((name) => stateOf(name) === 'prompt')
        const out: Record<string, string> = {}
        for (const name of names) {
          if (name !== 'sample' && name !== 'network') {
            out[name] = stateOf(name)
            continue
          }
          out[name] = granted(name) || (await api.grant(name)) ? 'granted' : 'denied'
        }
        return void reply(target, nonce, id, true, { value: args.names === undefined ? states() : out })
      }
      throw { code: 'invalid_input', message: `不认识的 permissions 操作 ${method}` }
    }
    if (cap === 'network') {
      if (method !== 'origins') throw { code: 'invalid_input', message: `不认识的 network 操作 ${method}` }
      return void reply(target, nonce, id, true, { value: granted('network') ? declared.networkOrigins : [] })
    }
    throw { code: 'invalid_input', message: `不认识的能力 ${cap}` }
  }

  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return
    const message = event.data as Message | null
    if (!message || message.__claude !== 1 || message.nonce !== nonce || typeof message.id !== 'string') return
    const target = event.source as Window
    const id = message.id
    void (async () => {
      if (message.op === 'use') {
        const declared = options.declared()
        const readOnly = readOnlyNow()
        const viewer = viewerNow()
        const name = String(message.name ?? '')
        let ok: boolean
        if (name === 'permissions') ok = true
        else if (name === 'artifact') ok = declared.artifact
        else if (name === 'comments') ok = declared.comments
        else if (name === 'assets') ok = declared.assets && (viewer.canEdit || declared.assetsUpload === 'interact') && !readOnly
        else if (name === 'sample') ok = declared.sample && !readOnly
        else if (name === 'user') ok = true
        else if (!declaredCap(name)) ok = false
        else if (name === 'network') ok = granted(name) || (await api.grant(name as GrantCapability))
        else ok = true
        options.onUse?.(name, ok)
        if (!ok) return reply(target, nonce, id, false, { error: { code: 'not_granted', message: '' } })
        if (name !== 'artifact') openStream()
        return reply(target, nonce, id, true, { value: {} })
      }
      if (message.op === 'call') return onCall(message, target, id)
      if (message.op === 'sample') return callSample(message, target, id)
      throw { code: 'invalid_input', message: '不认识的操作' }
    })().catch((error: { code?: string; message?: string; reason?: string; extra?: { live?: string; reason?: string } }) => {
      const reason = error.reason ?? error.extra?.reason
      reply(target, nonce, id, false, { error: { code: error.code ?? 'internal', message: error.message ?? String(error), ...(reason ? { reason } : {}), ...(error.extra?.live ? { live: error.extra.live } : {}) } })
    })
  }

  win.addEventListener('message', onMessage)
  openStream()
  return () => {
    win.removeEventListener('message', onMessage)
    stream?.close()
  }
}
