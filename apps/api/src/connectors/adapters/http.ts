import { createEgressFetch, CATALOG_HOSTS } from '../egress-fetch.js'
import { ConnectorError } from '../types.js'

const MAX_BYTES = 5_000_000
const MAX_TEXT_BYTES = 128_000
const TIMEOUT_MS = 30_000

/**
 * Fetch for index adapters, through the same connector exit. The API process
 * has no ambient proxy; production needs the controlled egress proxy on this
 * host.
 */
export class SourceHttp {
  readonly #fetch: typeof fetch

  constructor(options: { proxy?: string; allowPrivate?: boolean } = {}) {
    this.#fetch = createEgressFetch({ allowed: CATALOG_HOSTS, httpsOnly: !options.allowPrivate, allowPrivate: options.allowPrivate, ...(options.proxy ? { proxy: options.proxy } : {}) })
  }

  async json<T>(url: string, signal: AbortSignal): Promise<T> {
    const text = await this.#body(url, signal, 'application/json', MAX_BYTES)
    try {
      return JSON.parse(text) as T
    } catch {
      throw new ConnectorError('upstream_error', '来源返回的不是 JSON')
    }
  }

  /** Plain text, one file; skill frontmatter fetches stay small. */
  async text(url: string, signal: AbortSignal): Promise<string> {
    return await this.#body(url, signal, 'text/plain', MAX_TEXT_BYTES)
  }

  async #body(url: string, signal: AbortSignal, accept: string, limit: number): Promise<string> {
    let response: Response
    try {
      response = await this.#fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        headers: { accept, 'user-agent': 'zing-connectors/1' },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new ConnectorError('connect_failed', `来源连不上：${message.slice(0, 200)}`)
    }
    if (!response.ok) {
      const retry = response.headers.get('retry-after')
      throw new ConnectorError('upstream_error', `来源返回 ${response.status}${retry ? `，${retry} 秒后重试` : ''}`)
    }
    if (Number(response.headers.get('content-length') ?? 0) > limit) throw new ConnectorError('upstream_error', '来源这一页太大')
    let text = ''
    if (response.body) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let size = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) {
          await reader.cancel()
          throw new ConnectorError('upstream_error', '来源这一页太大')
        }
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    }
    return text
  }

  close(): void {}
}
