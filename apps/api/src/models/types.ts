export type ModelErrorCategory = 'key_invalid' | 'connect_failed' | 'model_not_found' | 'rate_limited' | 'upstream_error' | 'model_service_down'

export class ModelError extends Error {
  readonly category: ModelErrorCategory

  constructor(category: ModelErrorCategory, message: string) {
    super(message)
    this.category = category
  }
}

/** A provider as the settings page sees it: a preset one has no address of its own. */
export interface ProviderView {
  id: string
  name: string
  preset?: string
  baseUrl: string
  zone: string
  hint: string
  models: ModelLimitView[]
}

export interface ModelLimitView {
  model: string
  contextWindow: number
  maxOutput: number
}

export interface PresetView {
  id: string
  name: string
  note?: string
  kind: string
  added: boolean
  zones: { id: string; name: string }[]
  defaultZone: string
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
