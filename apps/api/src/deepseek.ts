import { ProxyAgent } from 'undici'

import type { ApiConfig } from './config.js'

const PRIVATE = /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/

export class DeepSeekCallError extends Error {
  readonly status?: number
  readonly timedOut: boolean

  constructor(message: string, options: { status?: number; timedOut?: boolean } = {}) {
    super(message)
    this.status = options.status
    this.timedOut = options.timedOut ?? false
  }
}

interface CallOptions {
  signal: AbortSignal
  timeoutMs: number
}

/** POST JSON to the DeepSeek application API. The key never reaches a caller. */
export async function deepseekJson(config: ApiConfig, path: string, body: unknown, options: CallOptions): Promise<unknown> {
  const url = `${config.deepseekBaseUrl}${path}`
  const timer = AbortSignal.timeout(options.timeoutMs)
  const dispatcher = config.deepseekProxy && !PRIVATE.test(new URL(url).hostname) ? new ProxyAgent(config.deepseekProxy) : undefined
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.deepseekApiKey}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([options.signal, timer]),
      ...(dispatcher ? { dispatcher } : {}),
    } as RequestInit)
  } catch (error) {
    if (timer.aborted) throw new DeepSeekCallError('DeepSeek 超时', { timedOut: true })
    throw new DeepSeekCallError(`DeepSeek 连不上：${(error as Error).message.slice(0, 120)}`)
  } finally {
    await dispatcher?.close().catch(() => undefined)
  }
  const text = await response.text()
  if (!response.ok) {
    let detail = text.slice(0, 160)
    try {
      const parsed = JSON.parse(text) as { error?: { message?: unknown } }
      if (typeof parsed.error?.message === 'string') detail = parsed.error.message
    } catch {
      // Keep the raw body.
    }
    throw new DeepSeekCallError(`DeepSeek 回答 ${response.status}${detail === '' ? '' : `：${detail.slice(0, 120)}`}`, { status: response.status })
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new DeepSeekCallError('DeepSeek 回的不是 JSON')
  }
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

/** Sites DeepSeek reads better: client-rendered help centers and WeChat. */
export function deepseekFirst(url: URL): boolean {
  return url.hostname === 'mp.weixin.qq.com' || hostMatches(url.hostname, 'feishu.cn') || hostMatches(url.hostname, 'larkoffice.com')
}

/** Sites where our own fetcher is the only one that works. */
export function ownFirst(url: URL): boolean {
  return url.hostname === 'raw.githubusercontent.com' || url.pathname.toLowerCase().endsWith('.pdf') || hostMatches(url.hostname, 'blog.csdn.net') || hostMatches(url.hostname, 'csdn.net')
}

/** DeepSeek returns 404 for everything it cannot read, not just missing pages. */
export async function deepseekFetchPage(config: ApiConfig, url: string, signal: AbortSignal, timeoutMs: number): Promise<{ title: string; text: string }> {
  const raw = (await deepseekJson(config, '/v1/tools/fetch', { url }, { signal, timeoutMs })) as { title?: unknown; content?: unknown }
  if (typeof raw.content !== 'string') throw new DeepSeekCallError('DeepSeek 没给正文')
  return { title: typeof raw.title === 'string' ? raw.title : '', text: raw.content }
}

/** Short human reason for the fallback note. */
export function deepseekReason(error: unknown): string {
  if (!(error instanceof DeepSeekCallError)) return (error as Error).message
  if (error.timedOut) return '超时'
  if (error.status === 401) return 'key 没通过'
  if (error.status === 402) return '余额不足'
  if (error.status === 429) return '请求太多被限流'
  if (error.status !== undefined && error.status >= 500) return `上游 ${error.status}`
  return error.message
}
