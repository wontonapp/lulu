import { MagpieError, type MagpieClient, type MagpieModel, type MagpieProvider } from '../magpie.js'
import type { ModelStore } from './store.js'
import { validateBaseUrl } from './guard.js'
import { forgetVisionProbes } from '../vision.js'
import { classifyModelError, ModelError, type PresetView, type ProviderView } from './types.js'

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

/** fetch for calls to the gateway itself: its absence is `model_service_down`. */
export async function gatewayFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (error) {
    if (init?.signal?.aborted) throw error
    throw new ModelError('model_service_down', `模型服务连不上：${(error as Error).message}`)
  }
}

/** The presets a person can pick; local and remote magpies need more than a key. */
export class ModelService {
  readonly #store: ModelStore
  readonly #admin: MagpieClient
  readonly #baseUrl: string
  readonly #proxy: string
  readonly #enabled: boolean

  get enabled(): boolean {
    return this.#enabled
  }
  readonly #keyLock = new Map<string, Promise<unknown>>()

  constructor(store: ModelStore, admin: MagpieClient, baseUrl: string, proxy = '', enabled = true) {
    this.#store = store
    this.#admin = admin
    this.#baseUrl = baseUrl
    this.#proxy = proxy
    this.#enabled = enabled
  }

  /** `u` + the whole user id without dashes; provider ids carry it. */
  #prefix(userId: string): string {
    return `u${userId.replaceAll('-', '')}`
  }

  #owned(userId: string, providerId: string): string {
    const prefix = this.#prefix(userId)
    if (!providerId.startsWith(`${prefix}-`)) throw new ModelError('upstream_error', '没这个服务商')
    return providerId
  }

  async presets(userId: string): Promise<PresetView[]> {
    if (!this.#enabled) return []
    const [all, providers] = await Promise.all([this.#admin.presets(), this.#admin.providers()])
    const mine = new Set(providers.filter((row) => row.id.startsWith(`${this.#prefix(userId)}-`)).map((row) => row.preset))
    return all
      .map((row) => {
        const zones = row.regions?.length ? row.regions.map(({ id, name }) => ({ id, name })) : [{ id: 'public', name: '公网' }]
        return { id: row.id, name: row.name, kind: row.kind, zones, defaultZone: zones.find((zone) => zone.id === 'global')?.id ?? zones[0]!.id, ...(row.note ? { note: row.note } : {}), added: mine.has(row.id) }
      })
  }

  /** A proxy refusal is the address's fault, not the key's. */
  #addressRefused(error: unknown): unknown {
    if (!(error instanceof MagpieError)) return error
    const text = error.message
    if (text.includes('地址不允许')) return new ModelError('connect_failed', text)
    if (/Request rejected by proxy|dial tcp 127\.0\.0\.1/.test(text)) return new ModelError('connect_failed', `地址不允许：${text}`)
    return error
  }

  #providerView(userId: string, row: MagpieProvider, names: Record<string, string>): ProviderView {
    // The masked key Magpie shows, e.g. `u1abcd-deepseek/sk-…1234`.
    const hint = Object.entries(names).find(([key]) => key.startsWith(`${row.id}/`))?.[1].split('/')[1] ?? ''
    const models = (row.models ?? []).map((model) => {
      const saved = this.#store.limits(userId, row.id, model.id)
      return { model: model.id, contextWindow: saved?.context_window ?? model.context ?? 32_768, maxOutput: saved?.max_output ?? model.output ?? 4_096 }
    })
    return {
      id: row.id,
      name: row.name,
      ...(row.preset ? { preset: row.preset } : {}),
      baseUrl: row.chat ?? '',
      zone: row.zone ?? 'public',
      hint,
      models,
    }
  }

  async list(userId: string): Promise<ProviderView[]> {
    if (!this.#enabled) return []
    const [providers, keys] = await Promise.all([this.#admin.providers(), this.#admin.gatewayKeys().catch(() => ({ keys: [], accountNames: {} }))])
    const prefix = `${this.#prefix(userId)}-`
    const mine = providers.filter((row) => row.id.startsWith(prefix))
    return mine.map((row) => this.#providerView(userId, row, keys.accountNames))
  }

  /** One provider id for this user, never an existing one. */
  async #freeId(userId: string, slug: string): Promise<string> {
    const providers = await this.#admin.providers()
    const base = `${this.#prefix(userId)}-${slug}`
    if (!providers.some((row) => row.id === base)) return base
    for (let n = 2; ; n += 1) {
      if (!providers.some((row) => row.id === `${base}-${n}`)) return `${base}-${n}`
    }
  }

  /** Same-user key creation runs one at a time; two first adds must not delete each other's key. */
  async #withKeyLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#keyLock.get(userId) ?? Promise.resolve()
    const current = previous.then(work, work)
    this.#keyLock.set(userId, current)
    try {
      return await current
    } finally {
      if (this.#keyLock.get(userId) === current) this.#keyLock.delete(userId)
    }
  }

  async #dropOldKeys(name: string, keep: string): Promise<void> {
    const { keys } = await this.#admin.gatewayKeys()
    for (const row of keys) {
      if (row.name === name && row.id !== keep) await this.#admin.removeGatewayKey(row.id).catch(() => undefined)
    }
  }

  /** Creates or reuses the user's gateway key, held to the platform and their own providers. */
  async #key(userId: string): Promise<{ id: string; secret: string }> {
    const name = this.#prefix(userId)
    const held = ['platform/*', `${name}-*/*`]
    const secret = this.#store.key(userId)
    const { keys } = await this.#admin.gatewayKeys()
    const known = keys.filter((row) => row.name === name).at(-1)
    if (secret !== null && known && known.masked?.endsWith(this.#store.hint(userId).slice(-4))) {
      await this.#admin.setKeyModels(known.id, held)
      await this.#dropOldKeys(name, known.id)
      return { id: known.id, secret }
    }
    const made = await this.#admin.addGatewayKey(name)
    try {
      await this.#admin.setKeyModels(made.id, held)
    } catch (error) {
      await this.#admin.removeGatewayKey(made.id).catch(() => undefined)
      throw error
    }
    this.#store.setKey(userId, made.secret)
    await this.#dropOldKeys(name, made.id)
    return made
  }

  /**
   * A preset needs only its key; a custom one an address, checked before Magpie
   * sees it. The key is tried once, and a provider whose key fails is removed.
   */
  async add(userId: string, input: { preset?: string; name?: string; baseUrl?: string; zone?: string; key: string }): Promise<{ provider: ProviderView; models: { id: string; contextWindow?: number }[] }> {
    const presets = await this.#admin.presets()
    const preset = input.preset ? presets.find((row) => row.id === input.preset) : undefined
    if (input.preset && !preset) throw new ModelError('upstream_error', '没有这个预设服务商')
    const region = preset?.regions?.find((row) => row.id === (input.zone ?? ''))
    const zone = preset?.regions?.length ? (input.zone ?? (preset.regions.find((row) => row.id === 'global') ?? preset.regions[0])!.id) : 'public'
    if (preset?.regions?.length && !preset.regions.some((row) => row.id === zone)) throw new ModelError('upstream_error', '没有这个地区')
    const presetChat = region?.chat ?? preset?.regions?.find((row) => row.id === zone)?.chat ?? preset?.chat
    if (presetChat) await validateBaseUrl(presetChat)
    if (!preset) {
      if (!input.baseUrl) throw new ModelError('connect_failed', '地址和 key 都要填')
      await validateBaseUrl(input.baseUrl)
    }
    const slug = preset?.id ?? 'custom'
    const id = await this.#freeId(userId, slug)
    const name = (input.name?.trim() || preset?.name || new URL(input.baseUrl ?? 'https://x').hostname).slice(0, 60)
    let saved
    try {
      saved = await this.#admin.saveProvider({
        id,
        name,
        key: input.key.trim(),
        ...(preset ? { preset: preset.id, zone } : { chat: input.baseUrl }),
        isNew: true,
        ...(this.#proxy ? { proxy: this.#proxy } : {}),
      })
    } catch (error) {
      throw this.#addressRefused(error)
    }
    let models = saved?.models ?? []
    if (models.length === 0) {
      models = await this.#admin.providerModels(id).catch(async (error: unknown) => {
        await this.#admin.deleteProvider(id).catch(() => undefined)
        throw this.#addressRefused(error)
      })
    }
    if (models.length === 0) {
      await this.#admin.deleteProvider(id).catch(() => undefined)
      throw new ModelError('model_not_found', '这个地址没有给模型列表，先填一个能列模型的地址')
    }
    try {
      await this.#withKeyLock(userId, () => this.#key(userId))
    } catch (error) {
      await this.#admin.deleteProvider(id).catch(() => undefined)
      throw error
    }
    let results
    try {
      results = await this.#admin.testProvider(id)
    } catch (error) {
      await this.#admin.deleteProvider(id).catch(() => undefined)
      throw error
    }
    if (results.length === 0 || results.every((row) => !row.ok)) {
      await this.#admin.deleteProvider(id).catch(() => undefined)
      const first = results[0]
      if (!first) throw new ModelError('upstream_error', '网关没返回测试结果，再试一次')
      const category = (first.error ?? '').includes('地址不允许') ? 'connect_failed' : classifyModelError(first.status, first.error ?? '')
      throw new ModelError(category, first.error ?? '服务商连不上')
    }
    const { accountNames } = await this.#admin.gatewayKeys()
    const hint = Object.entries(accountNames).find(([key]) => key.startsWith(`${id}/`))?.[1].split('/')[1] ?? ''
    return {
      provider: { id, name, ...(preset ? { preset: preset.id } : {}), baseUrl: saved?.chat ?? input.baseUrl ?? '', zone: saved?.zone ?? zone, hint, models: [] },
      models: models.map((model) => ({ id: model.id, ...(model.context ? { contextWindow: model.context } : {}) })),
    }
  }

  /** Tries the provider once and returns its models, limits included. */
  async test(userId: string, providerId: string): Promise<{ models: { id: string; contextWindow?: number }[] }> {
    const id = this.#owned(userId, providerId)
    const results = await this.#admin.testProvider(id)
    const first = results.find((row) => row.ok) ?? results[0]
    if (!first?.ok) throw new ModelError(classifyModelError(first?.status, first?.error ?? ''), first?.error ?? '连不上这个服务商')
    const models = await this.models(userId, id)
    return { models: models.map((model) => ({ id: model.model, contextWindow: model.contextWindow })) }
  }

  async models(userId: string, providerId: string): Promise<{ model: string; contextWindow: number; maxOutput: number }[]> {
    const id = this.#owned(userId, providerId)
    const models = await this.#admin.providerModels(id)
    return models
      .filter((model: MagpieModel) => model.on !== false)
      .map((model) => {
        const saved = this.#store.limits(userId, id, model.id)
        return { model: model.id, contextWindow: saved?.context_window ?? model.context ?? 32_768, maxOutput: saved?.max_output ?? model.output ?? 4_096 }
      })
  }

  async remove(userId: string, providerId: string): Promise<boolean> {
    const id = this.#owned(userId, providerId)
    const providers = await this.#admin.providers()
    if (!providers.some((row) => row.id === id)) return false
    await this.#admin.deleteProvider(id)
    if (this.#store.choice(userId)?.providerId === id) {
      this.#store.clearChoice(userId)
      forgetVisionProbes()
    }
    return true
  }

  async choose(userId: string, providerId: string, model: string): Promise<void> {
    const id = this.#owned(userId, providerId)
    const models = await this.models(userId, id)
    const found = models.find((row) => row.model === model)
    if (!found) throw new ModelError('model_not_found', '这个服务商没有这个模型')
    this.#store.setLimits(userId, id, model, { contextWindow: found.contextWindow, maxOutput: found.maxOutput })
    this.#store.choose(userId, id, model)
    forgetVisionProbes()
  }

  async provider(userId: string, providerId: string): Promise<ProviderView | undefined> {
    return (await this.list(userId)).find((row) => row.id === providerId)
  }

  async limits(userId: string, providerId: string, model: string): Promise<{ contextWindow: number; maxOutput: number }> {
    const models = await this.models(userId, providerId)
    const found = models.find((row) => row.model === model)
    return found ?? { contextWindow: 32_768, maxOutput: 4_096 }
  }

  setLimits(userId: string, providerId: string, model: string, limits: { contextWindow?: number; maxOutput?: number }): void {
    this.#owned(userId, providerId)
    this.#store.setLimits(userId, providerId, model, limits)
  }

  /** A platform-owned provider chosen by role; the platform key pays. */
  resolvePlatform(snapshot: { providerId: string; model: string; contextWindow: number; maxOutput: number }): ResolvedModel {
    const key = this.#store.key('platform')
    if (!key) throw new ModelError('key_invalid', '官方模型的服务商没有 key，去后台重填')
    return {
      source: 'own',
      platform: true,
      baseUrl: this.#baseUrl,
      key,
      model: `${snapshot.providerId}/${snapshot.model}`,
      contextWindow: snapshot.contextWindow,
      maxOutput: snapshot.maxOutput,
      fetch: gatewayFetch,
    }
  }

  /** Everything this user kept in Magpie and here; remote failures don't block deletion. */
  async purgeUser(userId: string): Promise<void> {
    if (!this.#enabled) {
      this.#store.purge(userId)
      return
    }
    const prefix = this.#prefix(userId)
    try {
      const providers = await this.#admin.providers()
      for (const row of providers) {
        if (row.id.startsWith(`${prefix}-`)) await this.#admin.deleteProvider(row.id).catch(() => undefined)
      }
      const { keys } = await this.#admin.gatewayKeys()
      for (const row of keys) {
        if (row.name === prefix) await this.#admin.removeGatewayKey(row.id).catch(() => undefined)
      }
    } catch {
      // Magpie unreachable: the local rows still go, the remote ones are stale.
    }
    this.#store.purge(userId)
  }

  vision(userId: string, model: string): boolean | undefined {
    return this.#store.vision(userId, model)
  }

  setVision(userId: string, model: string, value: boolean): void {
    this.#store.setVision(userId, model, value)
  }

  /** The stored BYOK choice, or null while BYOK is off. */
  choice(userId: string): { providerId: string; model: string } | null {
    return this.#enabled ? this.#store.choice(userId) : null
  }

  /** The user's model, or null for the platform default. No fallback. */
  resolve(userId: string): ResolvedModel | null {
    if (!this.#enabled) return null
    const choice = this.#store.choice(userId)
    if (!choice) return null
    const key = this.#store.key(userId)
    if (!key) throw new ModelError('key_invalid', '还没配好模型网关，重新添加一次服务商')
    const limits = this.#store.limits(userId, choice.providerId, choice.model)
    if (!limits) throw new ModelError('upstream_error', '选的服务商被改了，重新选一个模型')
    return {
      source: 'own',
      baseUrl: this.#baseUrl,
      key,
      model: `${choice.providerId}/${choice.model}`,
      contextWindow: limits.context_window,
      maxOutput: limits.max_output,
      fetch: gatewayFetch,
    }
  }
}
