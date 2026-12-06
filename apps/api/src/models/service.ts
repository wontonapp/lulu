import type { Cidr } from '../webhook.js'
import { guardedFetch, parseAllowNets, validateBaseUrl } from './guard.js'
import type { ModelStore } from './store.js'
import { classifyModelError, ModelError, type ProviderView } from './types.js'

export interface ResolvedModel {
  source: 'own'
  /** True when the platform's key pays, not the account's. */
  platform?: true
  baseUrl: string
  key: string
  model: string
  contextWindow: number
  maxOutput: number
  fetch: typeof fetch
}

const LIST_TIMEOUT_MS = 20_000

export class ModelService {
  readonly #store: ModelStore

  constructor(store: ModelStore) {
    this.#store = store
  }

  #nets(): Cidr[] {
    return parseAllowNets(this.#store.allowNets().join(' ')).nets
  }

  /** One `/models` call; key goes in the header only. */
  async listModels(baseUrl: string, key: string): Promise<{ id: string; contextWindow?: number }[]> {
    const url = await validateBaseUrl(baseUrl, this.#nets())
    const target = `${url.toString().replace(/\/$/, '')}/models`
    let response: Response
    try {
      response = await fetch(target, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new ModelError('connect_failed', (error as Error).message)
    }
    const text = (await response.text()).slice(0, 2_000)
    if (!response.ok) {
      throw new ModelError(classifyModelError(response.status, text), `服务商返回 ${response.status}：${text.slice(0, 200)}`)
    }
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      throw new ModelError('upstream_error', '服务商返回的不是 JSON')
    }
    const rows = Array.isArray(body) ? body : (body as { data?: unknown }).data
    if (!Array.isArray(rows)) throw new ModelError('upstream_error', '返回里没有模型列表')
    const models = new Map<string, { id: string; contextWindow?: number }>()
    for (const row of rows) {
      if (typeof row === 'string') {
        models.set(row, { id: row })
        continue
      }
      const id = (row as { id?: unknown }).id
      if (typeof id !== 'string') continue
      const context = (row as { context_length?: unknown; context_window?: unknown }).context_length ?? (row as { context_window?: unknown }).context_window
      models.set(id, { id, ...(typeof context === 'number' && Number.isFinite(context) ? { contextWindow: Math.round(context) } : {}) })
    }
    if (models.size === 0) throw new ModelError('upstream_error', '这个地址没有可用模型')
    return [...models.values()]
  }

  async add(userId: string, input: { name?: string; baseUrl: string; key: string }): Promise<{ provider: ProviderView; models: { id: string; contextWindow?: number }[] }> {
    const models = await this.listModels(input.baseUrl, input.key)
    const url = new URL(input.baseUrl.trim())
    const provider = this.#store.create(userId, (input.name ?? url.hostname).slice(0, 60), input.baseUrl.trim().replace(/\/$/, ''), input.key.trim())
    return { provider, models }
  }

  async test(userId: string, id: string): Promise<{ id: string; contextWindow?: number }[]> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ModelError('upstream_error', '没这个服务商')
    return this.listModels(row.base_url, this.#store.key(id))
  }

  choose(userId: string, providerId: string, model: string, limits?: { contextWindow?: number; maxOutput?: number }): void {
    const row = this.#store.raw(userId, providerId)
    if (!row) throw new ModelError('upstream_error', '没这个服务商')
    const name = model.trim()
    this.#store.setLimits(userId, providerId, name, limits ?? {})
    this.#store.choose(userId, providerId, name)
  }

  limits(userId: string, providerId: string, model: string): { contextWindow: number; maxOutput: number } {
    const row = this.#store.limits(userId, providerId, model)
    return { contextWindow: row?.context_window ?? 32_768, maxOutput: row?.max_output ?? 4_096 }
  }

  /** A platform-owned provider chosen by role; the key never belongs to a user. */
  resolvePlatform(snapshot: { providerId: string; model: string; contextWindow: number; maxOutput: number }): ResolvedModel {
    const row = this.#store.raw('platform', snapshot.providerId)
    if (!row) throw new ModelError('upstream_error', '官方模型的服务商被删了，去后台重选')
    const key = this.#store.key(row.id)
    if (!key) throw new ModelError('key_invalid', '官方模型的服务商没有 key，去后台重填')
    return {
      source: 'own',
      platform: true,
      baseUrl: row.base_url,
      key,
      model: snapshot.model,
      contextWindow: snapshot.contextWindow,
      maxOutput: snapshot.maxOutput,
      fetch: guardedFetch(this.#nets()),
    }
  }

  /** The user's own model, or null for the platform default. No fallback. */
  resolve(userId: string): ResolvedModel | null {
    const choice = this.#store.choice(userId)
    if (!choice) return null
    const row = this.#store.raw(userId, choice.providerId)
    if (!row) throw new ModelError('upstream_error', '选的服务商被删了，重新选一个')
    const key = this.#store.key(row.id)
    if (!key) throw new ModelError('key_invalid', '这个服务商没有 key，重新填一次')
    const limits = this.limits(userId, row.id, choice.model)
    return { source: 'own', baseUrl: row.base_url, key, model: choice.model, contextWindow: limits.contextWindow, maxOutput: limits.maxOutput, fetch: guardedFetch(this.#nets()) }
  }
}
