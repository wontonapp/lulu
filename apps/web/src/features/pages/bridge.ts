/**
 * Shell side of the page bridge. Only messages from this exact iframe and with
 * the nonce minted for this load are accepted. The bridge never holds page
 * data itself; the callbacks carry it to the API.
 */
export type BridgeCapability = 'storage:shared' | 'model' | 'network'

export interface BridgeApi {
  kv: {
    get: (scope: string, key: string) => Promise<unknown>
    set: (scope: string, key: string, value: unknown) => Promise<void>
    delete: (scope: string, key: string) => Promise<void>
    list: (scope: string, prefix: string) => Promise<{ key: string; value: unknown }[]>
  }
  model: (input: string, system?: string) => Promise<string>
  hasGrant: (capability: BridgeCapability) => boolean
  /** Opens the consent dialog; true when the viewer agreed. */
  askGrant: (capability: BridgeCapability) => Promise<boolean>
}

export interface BridgeOptions {
  window: Window
  iframe: HTMLIFrameElement
  nonce: string
  declared: { storage: boolean; model: boolean; network: boolean }
  api: BridgeApi
  onUse?: (name: string, granted: boolean) => void
}

interface Message {
  __zing?: number
  nonce?: string
  id?: string
  op?: string
  name?: string
  method?: string
  scope?: string
  key?: string
  value?: unknown
  prefix?: string
  input?: string
  system?: string
}

class ApiError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function reply(target: Window, nonce: string, id: string, ok: boolean, body: { value?: unknown; error?: { code: string; message: string } }): void {
  target.postMessage({ __zing: 1, nonce, id, ok, ...body }, '*')
}

export function newNonce(): string {
  return crypto.randomUUID()
}

export function bridgeUrl(src: string, nonce: string): string {
  const url = new URL(src)
  url.searchParams.set('__zing', nonce)
  return url.toString()
}

export function createPageBridge(options: BridgeOptions): () => void {
  const { window: win, iframe, nonce, declared, api } = options

  const capabilityFor = (name: string): BridgeCapability | null => {
    if (name === 'model') return 'model'
    if (name === 'storage') return 'storage:shared'
    return null
  }

  const use = (name: string): boolean => {
    if (name === 'storage') return declared.storage
    if (name === 'model') return declared.model
    if (name === 'network') return declared.network
    return false
  }

  const withGrant = async <T>(name: string, action: () => Promise<T>): Promise<T> => {
    try {
      return await action()
    } catch (error) {
      const capability = capabilityFor(name)
      if ((error as { code?: string }).code !== 'not_granted' || !capability) throw error
      if (!(await api.askGrant(capability))) throw new ApiError('denied', '看的人没同意')
      return action()
    }
  }

  const kv = async (message: Message): Promise<unknown> => {
    const scope = message.scope === 'mine' ? 'mine' : 'shared'
    const key = String(message.key ?? '')
    if (scope === 'shared') {
      if (message.method !== 'get' && message.method !== 'list' && !api.hasGrant('storage:shared')) {
        if (!(await api.askGrant('storage:shared'))) throw new ApiError('denied', '看的人没同意')
      }
      return withGrant('storage', async () => {
        if (message.method === 'get') return api.kv.get(scope, key)
        if (message.method === 'set') return api.kv.set(scope, key, message.value)
        if (message.method === 'delete') return api.kv.delete(scope, key)
        if (message.method === 'list') return (await api.kv.list(scope, String(message.prefix ?? ''))).map((entry) => entry.value)
        throw new ApiError('invalid_input', '不认识的存储操作')
      })
    }
    if (message.method === 'get') return api.kv.get(scope, key)
    if (message.method === 'set') return api.kv.set(scope, key, message.value)
    if (message.method === 'delete') return api.kv.delete(scope, key)
    if (message.method === 'list') return (await api.kv.list(scope, String(message.prefix ?? ''))).map((entry) => entry.value)
    throw new ApiError('invalid_input', '不认识的存储操作')
  }

  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return
    const message = event.data as Message | null
    if (!message || message.__zing !== 1 || message.nonce !== nonce || typeof message.id !== 'string') return
    const target = event.source as Window
    const id = message.id

    void (async () => {
      const name = String(message.name ?? '')
      if (message.op === 'use') {
        const granted = use(name)
        options.onUse?.(name, granted)
        reply(target, nonce, id, granted, granted ? { value: {} } : { error: { code: 'not_declared', message: '' } })
        return
      }
      if (message.op === 'kv') {
        reply(target, nonce, id, true, { value: await kv(message) })
        return
      }
      if (message.op === 'model') {
        if (!declared.model) throw new ApiError('not_declared', '网页没有声明 model')
        const text = await withGrant('model', () => api.model(String(message.input ?? ''), message.system))
        reply(target, nonce, id, true, { value: { text } })
        return
      }
      throw new ApiError('invalid_input', '不认识的操作')
    })().catch((error: Error & { code?: string }) => {
      reply(target, nonce, id, false, { error: { code: error.code ?? 'internal', message: error.message } })
    })
  }

  win.addEventListener('message', onMessage)
  return () => win.removeEventListener('message', onMessage)
}
