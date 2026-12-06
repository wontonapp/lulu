import { ProxyAgent } from 'undici'

import { ConnectorError } from '../types.js'

const MAX_BYTES = 5_000_000
const TIMEOUT_MS = 30_000

/**
 * Fetch for index adapters. The API process has no ambient proxy, while GitHub
 * needs one on this host; `pushProxy` is the existing configured egress.
 */
export class SourceHttp {
  readonly #dispatcher: ProxyAgent | undefined

  constructor(proxy: string) {
    if (proxy) this.#dispatcher = new ProxyAgent(proxy)
  }

  async json<T>(url: string, signal: AbortSignal): Promise<T> {
    let response: Response
    try {
      response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        headers: { accept: 'application/json', 'user-agent': 'zing-connectors/1' },
        ...(this.#dispatcher ? { dispatcher: this.#dispatcher } : {}),
      } as RequestInit)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new ConnectorError('connect_failed', `来源连不上：${message.slice(0, 200)}`)
    }
    if (!response.ok) {
      const retry = response.headers.get('retry-after')
      throw new ConnectorError('upstream_error', `来源返回 ${response.status}${retry ? `，${retry} 秒后重试` : ''}`)
    }
    const text = await response.text()
    if (text.length > MAX_BYTES) throw new ConnectorError('upstream_error', '来源这一页太大')
    try {
      return JSON.parse(text) as T
    } catch {
      throw new ConnectorError('upstream_error', '来源返回的不是 JSON')
    }
  }

  close(): void {
    void this.#dispatcher?.close()
  }
}
