import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { request } from 'undici'

import type { ApiConfig } from './config.js'
import { gatewayFetch, type ModelService, type ResolvedModel } from './models/service.js'
import { ModelError } from './models/types.js'

/**
 * The one gateway 噜噜 talks to. Inference and management both go here; no
 * vendor address or model list lives in this repo.
 */

const TIMEOUT_MS = 20_000

export interface MagpieRegion {
  id: string
  name: string
  chat?: string
}

export interface MagpiePreset {
  id: string
  name: string
  icon?: string
  kind: 'vendor' | 'partner' | 'relay' | 'local' | 'remote' | string
  note?: string
  chat?: string
  regions?: MagpieRegion[]
  zone?: string
}

export interface MagpieModel {
  id: string
  name?: string
  context?: number
  output?: number
  on?: boolean
}

export interface MagpieProvider {
  id: string
  name: string
  preset?: string
  chat?: string
  zone?: string
  models?: MagpieModel[]
}

export interface ProviderTestResult {
  protocol: string
  ok: boolean
  status?: number
  error?: string
}

export interface GatewayKey {
  id: string
  name: string
  masked?: string
  models?: string[]
}

/** A refusal from the gateway itself, with its status and code kept for classification. */
export class MagpieError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** `…/v1` in, `…` out: the management API hangs off the origin. */
export function magpieOrigin(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
}

/** Presets whose Chat endpoint accepts Anthropic-style cache marks. */
export function explicitCacheModel(model: string): boolean {
  return /(?:^|[\s/._-])(anthropic|claude|openrouter)(?=$|[\s/._-])/i.test(model)
}

function errorOf(body: unknown): { code: string; message: string } {
  const error = body !== null && typeof body === 'object' && 'error' in body ? body.error : undefined
  if (typeof error === 'string') return { code: '', message: error }
  if (error !== null && typeof error === 'object') {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : 'type' in error && typeof error.type === 'string' ? error.type : ''
    const message = 'message' in error && typeof error.message === 'string' ? error.message : 'gateway refused'
    return { code, message }
  }
  return { code: '', message: 'gateway refused' }
}

export class MagpieClient {
  readonly #origin: string
  readonly #adminKey: string

  constructor(baseUrl: string, adminKey: string) {
    this.#origin = magpieOrigin(baseUrl)
    this.#adminKey = adminKey
  }

  // undici's request, not fetch: fetch sends Sec-Fetch-Mode, and the
  // management API refuses anything carrying a browser's headers.
  async #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (this.#adminKey === '') throw new ModelError('model_service_down', '未启用自备模型网关')
    let status: number
    let text: string
    try {
      const response = await request(`${this.#origin}/v1/magpie/admin${path}`, {
        method: method as 'GET' | 'POST',
        headers: {
          authorization: `Bearer ${this.#adminKey}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headersTimeout: TIMEOUT_MS,
        bodyTimeout: TIMEOUT_MS,
      })
      status = response.statusCode
      text = await response.body.text()
    } catch (error) {
      throw new ModelError('model_service_down', `模型服务连不上：${(error as Error).message}`)
    }
    let parsed: unknown
    try {
      parsed = text === '' ? {} : JSON.parse(text)
    } catch {
      throw new MagpieError(status, 'bad_body', text.slice(0, 200))
    }
    if (status < 200 || status > 299) {
      const { code, message } = errorOf(parsed)
      throw new MagpieError(status, code, message)
    }
    return parsed as T
  }

  async presets(): Promise<MagpiePreset[]> {
    const body = await this.#call<{ presets?: MagpiePreset[] }>('GET', '/providers')
    return body.presets ?? []
  }

  async providers(): Promise<MagpieProvider[]> {
    const body = await this.#call<{ providers?: MagpieProvider[] }>('GET', '/providers')
    return body.providers ?? []
  }

  async provider(id: string): Promise<MagpieProvider | undefined> {
    return (await this.providers()).find((row) => row.id === id)
  }

  async saveProvider(input: {
    id: string
    name: string
    preset?: string
    chat?: string
    key: string
    models?: string[]
    zone?: string
    proxy?: string
    isNew?: boolean
  }): Promise<MagpieProvider | undefined> {
    const body = await this.#call<{ providers?: MagpieProvider[] }>('POST', '/provider/save', {
      id: input.id,
      name: input.name,
      ...(input.preset ? { preset: input.preset } : {}),
      ...(input.zone ? { zone: input.zone } : {}),
      ...(input.chat ? { chat: input.chat } : {}),
      key: input.key,
      ...(input.models ? { models: input.models } : {}),
      ...(input.proxy ? { proxy: input.proxy } : {}),
      ...(input.isNew ? { new: true } : {}),
    })
    return (body.providers ?? []).find((row) => row.id === input.id)
  }

  async testProvider(id: string): Promise<ProviderTestResult[]> {
    const body = await this.#call<{ results?: ProviderTestResult[] }>('POST', '/provider/test', { id })
    return body.results ?? []
  }

  async providerModels(id: string): Promise<MagpieModel[]> {
    const body = await this.#call<{ provider?: MagpieProvider }>('POST', '/provider/models', { id })
    return body.provider?.models ?? []
  }

  async deleteProvider(id: string): Promise<void> {
    await this.#call('POST', '/provider/delete', { id })
  }

  /** Keys and the masked provider keys, by `provider/<hash>`. */
  async gatewayKeys(): Promise<{ keys: GatewayKey[]; accountNames: Record<string, string> }> {
    const body = await this.#call<{ keys?: GatewayKey[]; accountNames?: Record<string, string> }>('GET', '/gateway-keys')
    return { keys: body.keys ?? [], accountNames: body.accountNames ?? {} }
  }

  /** The secret is in the answer only once; the gateway keeps a mask. */
  async addGatewayKey(name: string): Promise<{ id: string; secret: string }> {
    const body = await this.#call<{ secret?: string; keys?: GatewayKey[] }>('POST', '/gateway-keys/add-key', { name })
    const secret = body.secret
    // A reset volume leaves same-named keys: the new one is the tail the mask shows.
    const key = (body.keys ?? []).filter((row) => row.name === name).at(-1)
    if (!secret || !key || (key.masked !== undefined && !key.masked.endsWith(secret.slice(-6)))) {
      throw new MagpieError(200, 'bad_body', 'add-key returned no matching secret')
    }
    return { id: key.id, secret }
  }

  async setKeyModels(id: string, models: string[]): Promise<void> {
    await this.#call('POST', '/gateway-keys/models-key', { key: id, models })
  }

  async removeGatewayKey(id: string): Promise<void> {
    await this.#call('POST', '/gateway-keys/remove-key', { key: id })
  }
}

/** One provider instance shared by the call sites that used to build their own. */
export function chatProvider(input: { baseUrl: string; apiKey: string; name: string; fetch?: typeof fetch }) {
  return createOpenAICompatible({
    name: input.name,
    baseURL: input.baseUrl,
    apiKey: input.apiKey,
    includeUsage: true,
    ...(input.fetch ? { fetch: input.fetch } : {}),
  })
}

export type ModelPurpose = 'agent' | 'compact' | 'draft' | 'page' | 'mint'

/** What a call site needs to ask a model; the provider object never leaks out. */
export interface ChatTarget {
  source: 'platform' | 'own'
  model: string
  contextWindow: number
  maxOutput: number
  languageModel: LanguageModelV4
  /** Explicit `cache_control` marks: only for Anthropic-flavoured endpoints. */
  cacheControl: 'explicit' | 'none'
}

/** Design and audit stay on the platform model even when the user picked one. */
const PLATFORM_ONLY: ModelPurpose[] = ['mint']

/**
 * The single place a model is chosen. Every call site goes through it, so a
 * change of gateway or naming never touches them.
 */
export function modelFor(input: { config: ApiConfig; models?: ModelService }, userId: string | undefined, purpose: ModelPurpose, model?: string): ChatTarget {
  const own = userId !== undefined && !PLATFORM_ONLY.includes(purpose) ? (input.models?.resolve(userId) ?? null) : null
  if (own === null && model) return targetOf({ config: input.config }, { source: 'own', platform: true, baseUrl: input.config.modelBaseUrl, key: input.config.modelApiKey, model, contextWindow: input.config.modelContextWindow, maxOutput: input.config.modelMaxOutputTokens, fetch })
  return targetOf({ config: input.config }, own)
}

/** A model resolved elsewhere (an official snapshot) as a target; the platform's key pays. */
export function targetOf(input: { config: ApiConfig }, resolved: ResolvedModel | null): ChatTarget {
  const languageModel = chatProvider({
    baseUrl: resolved?.baseUrl ?? input.config.modelBaseUrl,
    apiKey: resolved?.key ?? input.config.modelApiKey,
    name: resolved ? 'own' : 'magpie',
    fetch: resolved ? resolved.fetch : gatewayFetch,
  }).chatModel(resolved?.model ?? input.config.modelName)
  const model = resolved?.model ?? input.config.modelName
  const explicit = explicitCacheModel(model)
  return {
    source: resolved ? (resolved.platform ? 'platform' : 'own') : 'platform',
    model,
    contextWindow: resolved?.contextWindow ?? input.config.modelContextWindow,
    maxOutput: resolved?.maxOutput ?? input.config.modelMaxOutputTokens,
    // The SDK-level contract against the container still has to run; keep it off until then.
    cacheControl: explicit && process.env.R77_EXPLICIT_CACHE === '1' ? 'explicit' : 'none',
    languageModel,
  }
}
