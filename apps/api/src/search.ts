import type { ApiConfig } from './config.js'

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

// Engines that answered from this host when the default set (bing/360) went quiet.
const FALLBACKS = ['!baidu_kaifa', '!bing']
const PRIMARY_TIMEOUT_MS = 8_000
const FALLBACK_TIMEOUT_MS = 12_000

/**
 * SearXNG query with engine fallbacks: an empty or slow default result set is
 * retried with an explicit engine before giving up. Network/HTTP failures are
 * retried too; the last error is thrown only when every attempt failed.
 */
export async function searxngSearch(
  config: ApiConfig,
  query: string,
  options: { limit: number; signal?: AbortSignal },
): Promise<SearchHit[]> {
  const run = async (text: string, timeoutMs: number): Promise<SearchHit[]> => {
    const url = new URL('/search', config.searxngUrl)
    url.searchParams.set('q', text)
    url.searchParams.set('format', 'json')
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await fetch(url, { signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout })
    if (!response.ok) throw new Error(`SearXNG answered ${response.status}`)
    const body = (await response.json()) as { results?: { title?: string; url?: string; content?: string }[] }
    return (body.results ?? [])
      .filter((hit) => typeof hit.url === 'string' && hit.url.startsWith('http'))
      .slice(0, options.limit)
      .map((hit) => ({ title: hit.title ?? hit.url ?? '', url: hit.url ?? '', snippet: (hit.content ?? '').slice(0, 400) }))
  }

  let lastError: unknown
  let hits = await run(query, PRIMARY_TIMEOUT_MS).catch((error: unknown) => {
    lastError = error
    return [] as SearchHit[]
  })
  for (const prefix of FALLBACKS) {
    if (hits.length > 0) break
    hits = await run(`${prefix} ${query}`, FALLBACK_TIMEOUT_MS).catch((error: unknown) => {
      lastError = error
      return [] as SearchHit[]
    })
  }
  if (hits.length === 0 && lastError !== undefined) throw lastError
  return hits
}
