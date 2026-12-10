import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

/**
 * A stand-in gateway for the API unit tests. It answers the management API and
 * the OpenAI routes with the same shapes Magpie does (measured against
 * 0.1.3900 and 0.1.4758); the real thing only runs in the contract test.
 */

export interface FakeModel {
  id: string
  name?: string
  context?: number
  output?: number
}

export interface FakeProvider {
  id: string
  name: string
  preset?: string
  chat?: string
  key: string
  models: FakeModel[]
  zone?: string
}

export interface FakeKey {
  id: string
  name: string
  secret: string
  models?: string[]
}

interface FakePreset {
  id: string
  name: string
  note?: string
  kind: string
  chat?: string
  models?: FakeModel[]
  regions?: { id: string; name: string; chat?: string }[]
}

export const PRESETS: FakePreset[] = [
  { id: 'deepseek', name: 'DeepSeek', note: 'DeepSeek', kind: 'vendor', chat: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-chat', context: 128_000, output: 8_192 }, { id: 'deepseek-reasoner', context: 128_000, output: 8_192 }], regions: [{ id: 'global', name: 'Global', chat: 'https://api.deepseek.com/v1' }, { id: 'cn', name: 'China', chat: 'https://api.deepseek.com/v1' }] },
  { id: 'moonshot', name: 'Kimi', note: 'Kimi', kind: 'vendor', chat: 'https://api.moonshot.cn/v1', models: [{ id: 'kimi-k2', context: 256_000, output: 8_192 }] },
  { id: 'kimi-code-plan-global', name: 'Kimi Code 套餐', kind: 'local', chat: 'https://api.kimi.ai/coding/v1', models: [{ id: 'kimi-plan', context: 256_000, output: 8_192 }] },
  { id: 'ollama', name: '本机 Ollama', kind: 'local', chat: 'http://localhost:11434/v1', models: [{ id: 'llama', context: 8_192, output: 2_048 }] },
  { id: 'zhipu', name: 'Zhipu GLM', kind: 'vendor', chat: 'https://open.bigmodel.cn/api/paas/v4', models: [{ id: 'glm-5', context: 200_000, output: 8_192 }] },
]

export class FakeMagpie {
  readonly adminKey = 'sk-magpie-key-admin-fake'
  readonly providers = new Map<string, FakeProvider>()
  readonly keys = new Map<string, FakeKey>()
  #server!: Server
  #next = 0
  /** Statuses the fake chat answers with instead of 200. */
  chatStatus = 200
  /** What a custom provider lists unless it is given its own models. */
  defaultModels: FakeModel[] = [{ id: 'custom-model', context: 8_000, output: 1_000 }]
  /** Answer models-key with 500. */
  failModels = false
  /** Answer provider test with no results. */
  emptyTest = false
  /** Answer a custom provider's save/list with the proxy's refusal. */
  refuseAddress = false
  /** With refuseAddress, the error a 127 redirect/loopback gives. */
  loopbackDial = false
  /** Milliseconds before answering add-key. */
  delayKeys = 0

  base = ''

  async start(): Promise<void> {
    this.#server = createServer((request, response) => {
      void this.#route(request, response)
    })
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#server.listen(0, '127.0.0.1', resolve)
    await promise
    const address = this.#server.address() as { port: number }
    this.base = `http://127.0.0.1:${address.port}`
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections()
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#server.close(() => resolve())
    await promise
  }

  addProvider(input: Partial<FakeProvider> & { id: string; key?: string }): FakeProvider {
    const row: FakeProvider = { name: input.id, key: 'k', models: [], ...input }
    this.providers.set(row.id, row)
    return row
  }

  addKey(name: string, models?: string[]): FakeKey {
    const row: FakeKey = { id: `key${++this.#next}`, name, secret: `sk-magpie-key-user-${this.#next}`, ...(models ? { models } : {}) }
    this.keys.set(row.id, row)
    return row
  }

  /** Provider wildcards, as the gateway itself holds a key's models. */
  allows(key: FakeKey, model: string): boolean {
    if (!key.models) return true
    return key.models.some((pattern) => {
      const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*')
      return new RegExp(`^${source}$`).test(model)
    })
  }

  /** The calling key, or the platform core key (all models) for `platform-key`. */
  #caller(request: IncomingMessage): FakeKey | undefined {
    const secret = (request.headers.authorization ?? '').replace(/^Bearer /, '')
    return [...this.keys.values()].find((row) => row.secret === secret) ?? (secret === 'platform-key' ? { id: 'core', name: 'core', secret } : undefined)
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://x')
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    const text = async (): Promise<Record<string, unknown>> => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      try {
        return JSON.parse(raw) as Record<string, unknown>
      } catch {
        return {}
      }
    }

    if (url.pathname.startsWith('/v1/magpie/admin')) {
      const key = (request.headers.authorization ?? '').replace(/^Bearer /, '')
      if (key === '') return json(401, { error: { code: 'admin_key_required', message: 'no key' } })
      if (key !== this.adminKey) return json(403, { error: { code: 'gateway_key_not_admin', message: 'not admin' } })
      const path = url.pathname.slice('/v1/magpie/admin'.length)
      if (request.method === 'GET' && path === '/providers') {
        return json(200, { providers: [...this.providers.values()], presets: PRESETS })
      }
      if (request.method === 'GET' && path === '/gateway-keys') {
        const accountNames: Record<string, string> = {}
        for (const provider of this.providers.values()) accountNames[`${provider.id}/h`] = `${provider.id}/sk-…${provider.key.slice(-4)}`
        return json(200, { keys: [...this.keys.values()], accountNames })
      }
      if (request.method === 'POST' && path === '/provider/save') {
        const body = await text()
        if (this.loopbackDial && typeof body.preset !== 'string') return json(400, { error: 'Get "http://127.0.0.1:3026/v1/models": dial tcp 127.0.0.1:3026: connect: connection refused' })
        if (this.refuseAddress && typeof body.preset !== 'string') return json(400, { error: '地址不允许：x 解析到 127.0.0.1，不是公网地址' })
        const id = String(body.id ?? '')
        const preset = typeof body.preset === 'string' ? PRESETS.find((row) => row.id === body.preset) : undefined
        const base = this.providers.get(id)
        const region = typeof body.zone === 'string' ? preset?.regions?.find((row) => row.id === body.zone) : undefined
        const row: FakeProvider = {
          id,
          name: String(body.name ?? base?.name ?? id),
          key: typeof body.key === 'string' && body.key !== '' ? body.key : (base?.key ?? ''),
          models: base?.models ?? preset?.models ?? this.defaultModels,
          ...(preset ? { preset: preset.id } : {}),
          ...(region?.chat ? { zone: region.id, chat: region.chat } : typeof body.chat === 'string' ? { chat: body.chat } : preset?.chat ? { chat: preset.chat } : {}),
        }
        this.providers.set(id, row)
        return json(200, { providers: [...this.providers.values()] })
      }
      if (request.method === 'POST' && path === '/provider/test') {
        const body = await text()
        const provider = this.providers.get(String(body.id))
        if (!provider) return json(400, { error: 'no such provider' })
        if (this.emptyTest) return json(200, { results: [] })
        const bad = provider.key.startsWith('sk-bad')
        return json(200, { results: [{ protocol: 'chat', ok: !bad, ...(bad ? { status: 401, error: 'api key is invalid' } : {}) }], provider })
      }
      if (request.method === 'POST' && path === '/provider/models') {
        const body = await text()
        const provider = this.providers.get(String(body.id))
        if (!provider) return json(400, { error: 'no such provider' })
        return json(200, { count: provider.models.length, provider })
      }
      if (request.method === 'POST' && path === '/provider/delete') {
        const body = await text()
        this.providers.delete(String(body.id))
        return json(200, { providers: [...this.providers.values()] })
      }
      if (request.method === 'POST' && path === '/gateway-keys/add-key') {
        if (this.delayKeys > 0) await new Promise((resolve) => setTimeout(resolve, this.delayKeys))
        const body = await text()
        const row = this.addKey(String(body.name ?? `key${this.#next}`))
        return json(200, { keys: [...this.keys.values()], secret: row.secret })
      }
      if (request.method === 'POST' && path === '/gateway-keys/models-key') {
        if (this.failModels) return json(500, { error: 'models-key failed' })
        const body = await text()
        const row = this.keys.get(String(body.key))
        if (!row) return json(400, { error: 'Key not found' })
        row.models = Array.isArray(body.models) ? (body.models as string[]) : []
        return json(200, { keys: [...this.keys.values()] })
      }
      if (request.method === 'POST' && path === '/gateway-keys/remove-key') {
        const body = await text()
        this.keys.delete(String(body.key))
        return json(200, { keys: [...this.keys.values()] })
      }
      return json(404, { error: `no route ${path}` })
    }

    if (url.pathname === '/v1/models') {
      const key = this.#caller(request)
      if (!key) return json(401, { error: { code: 'invalid_key', message: 'no such key' } })
      const data = [...this.providers.values()].flatMap((provider) =>
        provider.models
          .filter((model) => this.allows(key, `${provider.id}/${model.id}`))
          .map((model) => ({ id: `${provider.id}/${model.id}`, context_length: model.context, max_output_tokens: model.output })),
      )
      return json(200, { data })
    }

    if (url.pathname === '/v1/chat/completions') {
      const key = this.#caller(request)
      if (!key) return json(401, { error: { code: 'invalid_key', message: 'no such key' } })
      const body = await text()
      const model = String(body.model ?? '')
      const provider = [...this.providers.values()].find((row) => model === `${row.id}/${row.id}-model` || model.startsWith(`${row.id}/`))
      if (!provider) return json(404, { error: { code: 'not_found_error', message: `no model ${model}` } })
      if (!this.allows(key, model)) {
        return json(403, { error: { code: 'permission_error', message: `The gateway key "${key.name}" may not use ${model}` } })
      }
      if (this.chatStatus !== 200) return json(this.chatStatus, { error: { code: 'authentication_error', message: 'api key is invalid' } })
      if (body.stream === true) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
          `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        response.write(chunk({ role: 'assistant', content: '网关说' }))
        response.write(chunk({}, 'stop'))
        response.write('data: {"id":"x","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n')
        response.end()
        return
      }
      return json(200, {
        id: 'x',
        object: 'chat.completion',
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: '网关说' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      })
    }

    if (url.pathname === '/v1/magpie/usage') return json(200, { period: 'today', calls: 0 })
    json(404, { error: `no route ${url.pathname}` })
  }
}
