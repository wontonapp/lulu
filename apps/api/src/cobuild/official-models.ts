import { randomUUID } from 'node:crypto'

import type { CobuildRole } from '@cellar/shared'

import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import { ModelError } from '../models/types.js'
import { gatewayFetch, type ModelService, type ResolvedModel } from '../models/service.js'
import type { ModelStore } from '../models/store.js'

export interface OfficialSnapshot {
  kind: 'config' | 'provider'
  providerId?: string
  model: string
  contextWindow: number
  maxOutput: number
  supportsVision: boolean
}

interface RoleRow {
  role: CobuildRole
  provider_id: string | null
  model: string | null
  context_window: number
  max_output: number
  supports_vision: number
}

export class OfficialModels {
  readonly #db: Db
  readonly #config: ApiConfig
  readonly #models: ModelService
  readonly #store: ModelStore

  constructor(deps: { db: Db; config: ApiConfig; models: ModelService; store: ModelStore }) {
    this.#db = deps.db
    this.#config = deps.config
    this.#models = deps.models
    this.#store = deps.store
  }

  async roles(): Promise<(RoleRow & { providerName: string })[]> {
    const rows = this.#db.raw.prepare('SELECT * FROM cobuild_models').all() as unknown as RoleRow[]
    return Promise.all(rows.map(async (row) => {
      const provider = row.provider_id ? await this.#models.provider('platform', row.provider_id) : undefined
      return { ...row, providerName: provider?.name ?? '' }
    }))
  }

  /** Freeze the role choice; a later admin change only affects new sessions. */
  snapshot(role: CobuildRole): OfficialSnapshot {
    const row = this.#db.raw.prepare('SELECT * FROM cobuild_models WHERE role = ?').get(role) as unknown as RoleRow | undefined
    if (this.#models.enabled && row?.provider_id && row.model) {
      return {
        kind: 'provider',
        providerId: row.provider_id,
        model: row.model,
        contextWindow: row.context_window,
        maxOutput: row.max_output,
        supportsVision: row.supports_vision === 1,
      }
    }
    return {
      kind: 'config',
      model: this.#config.modelName,
      contextWindow: this.#config.modelContextWindow,
      maxOutput: this.#config.modelMaxOutputTokens,
      supportsVision: false,
    }
  }

  resolve(snapshot: OfficialSnapshot): { model: ResolvedModel; providerName: string } {
    if (snapshot.kind === 'provider' && this.#models.enabled) {
      return { model: this.#models.resolvePlatform({ providerId: snapshot.providerId!, model: snapshot.model, contextWindow: snapshot.contextWindow, maxOutput: snapshot.maxOutput }), providerName: snapshot.providerId ?? '' }
    }
    if (!this.#config.modelApiKey) throw new ModelError('key_invalid', '平台默认模型没有 key')
    return {
      model: { source: 'own', platform: true, baseUrl: this.#config.modelBaseUrl, key: this.#config.modelApiKey, model: this.#config.modelName, contextWindow: this.#config.modelContextWindow, maxOutput: this.#config.modelMaxOutputTokens, fetch: gatewayFetch },
      providerName: '平台默认',
    }
  }

  record(buildId: string, taskId: string, role: CobuildRole, snapshot: OfficialSnapshot, providerName: string): string {
    const id = randomUUID()
    this.#db.raw
      .prepare('INSERT INTO cobuild_model_uses (id, build_id, task_id, role, provider_id, provider_name, model, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, buildId, taskId, role, snapshot.providerId ?? null, providerName, snapshot.model, Date.now())
    return id
  }

  async save(role: CobuildRole, input: { providerId?: unknown; model?: unknown; contextWindow?: unknown; maxOutput?: unknown; supportsVision?: unknown }, adminId: string): Promise<void> {
    const providerId = typeof input.providerId === 'string' ? input.providerId : ''
    const model = typeof input.model === 'string' ? input.model.trim() : ''
    if (!providerId || !model) throw new ModelError('upstream_error', '要选服务商和模型')
    if (!(await this.#models.provider('platform', providerId))) throw new ModelError('upstream_error', '没有这个平台服务商')
    const contextWindow = Number(input.contextWindow)
    const maxOutput = Number(input.maxOutput)
    if (!Number.isFinite(contextWindow) || contextWindow < 2_000) throw new ModelError('upstream_error', '上下文窗口至少 2000')
    if (!Number.isFinite(maxOutput) || maxOutput < 256) throw new ModelError('upstream_error', '最长输出至少 256')
    this.#store.setLimits('platform', providerId, model, { contextWindow: Math.round(contextWindow), maxOutput: Math.round(maxOutput) })
    this.#db.raw
      .prepare('INSERT INTO cobuild_models (role, provider_id, model, context_window, max_output, supports_vision, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(role) DO UPDATE SET provider_id = excluded.provider_id, model = excluded.model, context_window = excluded.context_window, max_output = excluded.max_output, supports_vision = excluded.supports_vision, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(role, providerId, model, Math.round(contextWindow), Math.round(maxOutput), input.supportsVision === true ? 1 : 0, adminId, Date.now())
  }

  async removeProvider(id: string): Promise<void> {
    const used = this.#db.raw.prepare('SELECT role FROM cobuild_models WHERE provider_id = ?').get(id) as { role: string } | undefined
    if (used) throw new ModelError('upstream_error', `「${used.role}」还在用这个服务商`)
    if (!(await this.#models.remove('platform', id))) throw new ModelError('upstream_error', '没有这个平台服务商')
  }

  createProvider(input: { name?: unknown; baseUrl?: unknown; key?: unknown }): Promise<unknown> {
    const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : ''
    const key = typeof input.key === 'string' ? input.key.trim() : ''
    if (!baseUrl || !key) throw new ModelError('connect_failed', '地址和 key 都要填')
    return this.#models.add('platform', { baseUrl, key, ...(typeof input.name === 'string' ? { name: input.name } : {}) })
  }
}
