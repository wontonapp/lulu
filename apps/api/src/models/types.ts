export type ModelErrorCategory = 'key_invalid' | 'connect_failed' | 'model_not_found' | 'rate_limited' | 'upstream_error' | 'model_service_down'

export class ModelError extends Error {
  readonly category: ModelErrorCategory

  constructor(category: ModelErrorCategory, message: string) {
    super(message)
    this.category = category
  }
}

export interface ProviderView {
  id: string
  name: string
  baseUrl: string
  hint: string
  createdAt: number
  models: ModelLimitView[]
}

export interface ModelLimitView {
  model: string
  contextWindow: number
  maxOutput: number
}

export interface ProviderRow {
  id: string
  user_id: string
  name: string
  base_url: string
  created_at: number
  updated_at: number
}

export function classifyModelError(status: number | undefined, message: string): ModelErrorCategory {
  if (status === 401 || status === 403) return 'key_invalid'
  if (status === 404) return 'model_not_found'
  if (status === 429) return 'rate_limited'
  if (status === 408 || status === 504 || /timed out|timeout|ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed/i.test(message)) return 'connect_failed'
  if (status && status >= 400) return 'upstream_error'
  if (/invalid.*key|unauthori[sz]ed|incorrect api key/i.test(message)) return 'key_invalid'
  return 'upstream_error'
}
