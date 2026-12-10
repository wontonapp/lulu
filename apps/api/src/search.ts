import type { ApiConfig } from './config.js'
import type { Db } from './db.js'
import { deepseekJson, deepseekReason } from './deepseek.js'

export interface SearchHit {
  title: string
  url: string
  snippet: string
  source: 'deepseek' | 'searxng'
}

export interface SearchOutcome {
  query: string
  results: SearchHit[]
  source: 'deepseek' | 'searxng'
  note?: string
}

export interface SearchContext {
  config: ApiConfig
  userId: string
  signal?: AbortSignal
  db?: Db
}

// Engines that answered from this host when the default set (bing/360) went quiet.
const FALLBACKS = ['!baidu_kaifa', '!bing']
const SITE = /(?:^|\s)site:(\S+)/i
const LANG = /\blang:/i
const PRIMARY_TIMEOUT_MS = 8_000
const FALLBACK_TIMEOUT_MS = 12_000
const DAILY_DEEPSEEK_SEARCHES = 200

type Script = 'han' | 'latin' | 'kana' | 'hangul' | 'cyrillic' | 'arabic' | 'other'

const ALLOWED: Record<string, Script[]> = {
  zh: ['han', 'latin'],
  en: ['latin', 'han'],
  ja: ['han', 'kana', 'latin'],
  ko: ['hangul', 'han', 'latin'],
  ru: ['cyrillic', 'latin'],
  ar: ['arabic', 'latin'],
  other: ['han', 'latin', 'kana', 'hangul', 'cyrillic', 'arabic', 'other'],
}

function scriptCounts(text: string): Record<Script, number> {
  const counts = { han: 0, latin: 0, kana: 0, hangul: 0, cyrillic: 0, arabic: 0, other: 0 }
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) counts.han += 1
    else if ((code >= 0x3040 && code <= 0x30ff)) counts.kana += 1
    else if (code >= 0xac00 && code <= 0xd7af) counts.hangul += 1
    else if (code >= 0x0400 && code <= 0x04ff) counts.cyrillic += 1
    else if (code >= 0x0600 && code <= 0x06ff) counts.arabic += 1
    else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) counts.latin += 1
    else if (code > 0x7f) counts.other += 1
  }
  return counts
}

function queryLanguage(query: string): string {
  const counts = scriptCounts(query)
  if (counts.hangul > 0) return 'ko'
  if (counts.kana > 0) return 'ja'
  if (counts.han > 0) return 'zh'
  if (counts.cyrillic > 0) return 'ru'
  if (counts.arabic > 0) return 'ar'
  if (counts.latin > 0) return 'en'
  return 'other'
}

function allowedScripts(language: string): Script[] {
  return ALLOWED[language] ?? ALLOWED.other!
}

/** Results are mostly one script; a splash of another language still passes. */
function rightLanguage(text: string, allowed: Script[]): boolean {
  const counts = scriptCounts(text)
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
  if (total === 0) return true
  let foreign = 0
  for (const [script, count] of Object.entries(counts) as [Script, number][]) {
    if (!allowed.includes(script)) foreign += count
  }
  return foreign / total <= 0.2
}

function siteHost(query: string): string | null {
  const match = SITE.exec(query)
  if (!match?.[1]) return null
  return match[1].replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()
}

function onSite(url: string, site: string | null): boolean {
  if (site === null) return true
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === site || host.endsWith(`.${site}`)
  } catch {
    return false
  }
}

function dayStart(): number {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  return start.getTime()
}

function noteUsage(ctx: SearchContext, purpose: string, id: string): void {
  ctx.db?.addUsage({
    id: id || crypto.randomUUID(),
    userId: ctx.userId,
    scope: 'self',
    purpose,
    source: 'platform',
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  })
}

/** SearXNG query with engine fallbacks: an empty or slow default result set is
 * retried with an explicit engine before giving up. Network/HTTP failures are
 * retried too; the last error is thrown only when every attempt failed. */
export async function searxngSearch(
  config: ApiConfig,
  query: string,
  options: { limit: number; signal?: AbortSignal },
): Promise<SearchHit[]> {
  const site = siteHost(query)
  const run = async (text: string, timeoutMs: number): Promise<SearchHit[]> => {
    const url = new URL('/search', config.searxngUrl)
    url.searchParams.set('q', text)
    url.searchParams.set('format', 'json')
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await fetch(url, { signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout })
    if (!response.ok) throw new Error(`SearXNG answered ${response.status}`)
    const body = (await response.json()) as { results?: { title?: string; url?: string; content?: string }[] }
    return (body.results ?? [])
      .filter((hit) => typeof hit.url === 'string' && hit.url.startsWith('http') && onSite(hit.url, site))
      .slice(0, options.limit)
      .map((hit) => ({ title: hit.title ?? hit.url ?? '', url: hit.url ?? '', snippet: (hit.content ?? '').slice(0, 400), source: 'searxng' as const }))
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

interface DeepSeekHit {
  title?: unknown
  url?: unknown
  summary?: unknown
  snippet?: unknown
}

/** DeepSeek search, ranked and filtered for the query language. */
async function deepseekSearch(ctx: SearchContext, query: string, limit: number): Promise<SearchHit[]> {
  const language = queryLanguage(query)
  const langs = language === 'zh' || language === 'other' ? 'zh,en' : language === 'en' ? 'en,zh' : `${language},en`
  const withLang = LANG.test(query) ? query : `${query.slice(0, 128 - ` lang:${langs}`.length)} lang:${langs}`
  const body = { query: withLang.slice(0, 128), count: Math.min(Math.max(limit, 1), 50), need_content: false } as const
  const raw = (await deepseekJson(ctx.config, '/v1/tools/search', body, {
    signal: ctx.signal ?? new AbortController().signal,
    timeoutMs: ctx.config.deepseekTimeoutMs,
  })) as { results?: DeepSeekHit[] }
  const allowed = allowedScripts(language)
  const seenUrl = new Set<string>()
  const seenTitle = new Set<string>()
  const hits: SearchHit[] = []
  for (const hit of raw.results ?? []) {
    if (typeof hit.url !== 'string' || !hit.url.startsWith('http')) continue
    const title = typeof hit.title === 'string' ? hit.title : hit.url
    const snippet = (typeof hit.summary === 'string' ? hit.summary : typeof hit.snippet === 'string' ? hit.snippet : '').slice(0, 400)
    if (!rightLanguage(`${title} ${snippet}`, allowed)) continue
    let url: string
    try {
      const parsed = new URL(hit.url)
      parsed.hash = ''
      url = parsed.href
    } catch {
      continue
    }
    const titleKey = title.trim().toLowerCase()
    if (seenUrl.has(url) || (titleKey !== '' && seenTitle.has(titleKey))) continue
    seenUrl.add(url)
    if (titleKey !== '') seenTitle.add(titleKey)
    hits.push({ title, url, snippet, source: 'deepseek' })
  }
  // Sites that repeat other language versions or AI-rewritten pages go last.
  return hits
    .map((hit, index) => {
      const host = new URL(hit.url).hostname
      const volc = host === 'volcengine.com' || host.endsWith('.volcengine.com')
      return { hit, index, demoted: host === 'big5.www.gov.cn' || (volc && hit.url.includes('/article')) }
    })
    .sort((a, b) => Number(a.demoted) - Number(b.demoted) || a.index - b.index)
    .slice(0, limit)
    .map(({ hit }) => hit)
}

/** DeepSeek is primary; every failure, missing key and exhausted quota falls
 * back to SearXNG with a note the model can pass on. */
export async function searchWeb(ctx: SearchContext, query: string, limit: number): Promise<SearchOutcome> {
  const fallback = async (reason: string): Promise<SearchOutcome> => {
    const results = await searxngSearch(ctx.config, query, { limit, signal: ctx.signal })
    return { query, results, source: 'searxng', note: `这次用的备用搜索，原因：${reason}` }
  }
  if ((ctx.config.deepseekApiKey ?? '').trim() === '') return fallback('没配 DeepSeek key')
  const used = ctx.db?.usageCount(ctx.userId, 'deepseek_search', dayStart()) ?? 0
  if (used >= DAILY_DEEPSEEK_SEARCHES) return fallback(`今天的 ${DAILY_DEEPSEEK_SEARCHES} 次额度用完了`)
  try {
    const results = await deepseekSearch(ctx, query, limit)
    noteUsage(ctx, 'deepseek_search', '')
    if (results.length === 0) return fallback('DeepSeek 没搜到')
    return { query, results, source: 'deepseek' }
  } catch (error) {
    noteUsage(ctx, 'deepseek_search', '')
    return fallback(`DeepSeek 搜索失败（${deepseekReason(error)}）`)
  }
}
