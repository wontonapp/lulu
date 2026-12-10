import type { DatabaseSync } from 'node:sqlite'

import { GithubAdapter } from './adapters/github.js'
import { OfficialAdapter } from './adapters/official.js'
import { SkillsAdapter } from './adapters/skills.js'
import { PluginsAdapter } from './adapters/plugins.js'
import { SourceHttp } from './adapters/http.js'
import { SkillRepoAdapter } from './adapters/skill-repo.js'
import type { SourceAdapter, SyncState } from './adapters/types.js'
import { ConnectorError, type IndexItem, type InstallSpec } from './types.js'

const RETRY_MS = 60_000
const MAX_PAGES = 200

interface Row {
  source: string
  ref: string
  title: string
  subtitle: string
  description: string
  publisher: string
  verified: number
  license: string
  repo_url: string
  docs_url: string
  icon_url: string
  version: string | null
  payload: string
  updated_at: number
}

export interface MarketPage {
  items: IndexItem[]
  nextCursor: string | null
  syncing: boolean
  /** Per-source live-search failures for cold caches. */
  errors?: Record<string, string>
}

export type IndexConfig = { proxy?: string; allowPrivate?: boolean }

/**
 * Shared market cache. Sync is request-driven: a search only starts a pull
 * when that source is stale, then serves whatever is already stored.
 */
export class ConnectorIndex {
  readonly #db: DatabaseSync
  readonly #adapters: Map<string, SourceAdapter>
  readonly #running = new Set<string>()
  readonly #liveSearches = new Map<string, Promise<{ items: IndexItem[]; error: string | null }>>()
  readonly #http: SourceHttp
  #closed = false

  constructor(db: DatabaseSync, config: IndexConfig) {
    this.#db = db
    this.#http = new SourceHttp(config)
    this.#adapters = new Map<string, SourceAdapter>([
      ['mcp-official', new OfficialAdapter(this.#http)],
      ['mcp-github', new GithubAdapter(this.#http)],
      ['skill-anthropic', new SkillsAdapter(this.#http)],
      ['skill-community', new SkillRepoAdapter(this.#http, { id: 'skill-community', repo: 'beginwithu/agent-skills', manifest: '.claude-plugin/marketplace.json', license: 'MIT' })],
      ['skill-superpowers', new SkillRepoAdapter(this.#http, { id: 'skill-superpowers', repo: 'obra/superpowers', license: 'MIT' })],
      ['plugin-claude', new PluginsAdapter(this.#http, { id: 'plugin-claude', repo: 'anthropics/claude-plugins-official', listing: '.claude-plugin/marketplace.json' })],
      ['plugin-codex', new PluginsAdapter(this.#http, { id: 'plugin-codex', repo: 'openai/plugins', listing: '.agents/plugins/marketplace.json' })],
    ])
  }

  get sources(): { id: string; staleMs: number }[] {
    return [...this.#adapters.values()].map((adapter) => ({ id: adapter.id, staleMs: adapter.staleMs }))
  }

  item(source: string, ref: string): IndexItem {
    const row = this.#db.prepare('SELECT * FROM connector_index WHERE source = ? AND ref = ?').get(source, ref) as Row | undefined
    if (!row) throw new ConnectorError('not_installed', '目录里没有这个条目，重新搜一遍')
    return this.#view(row)
  }

  async resolve(source: string, ref: string): Promise<InstallSpec> {
    const adapter = this.#adapters.get(source)
    if (!adapter) throw new ConnectorError('connect_failed', `没有这个来源：${source}`)
    return await adapter.resolve(this.item(source, ref))
  }

  async search(query: string, source: string | undefined, cursor: string | undefined, limit = 20): Promise<MarketPage> {
    const wanted = source ? [...this.#adapters.values()].filter((adapter) => adapter.id === source) : [...this.#adapters.values()]
    if (source && wanted.length === 0) throw new ConnectorError('connect_failed', `没有这个来源：${source}`)
    let syncing = false
    for (const adapter of wanted) if (this.#maybeSync(adapter)) syncing = true
    // A finished live search does not mean the background pull is done.
    const pulling = syncing

    const filters: string[] = []
    const params: (string | number)[] = []
    if (source) {
      filters.push('source = ?')
      params.push(source)
    }
    const text = query.trim()
    if (text) {
      filters.push('(title LIKE ? OR description LIKE ? OR publisher LIKE ? OR ref LIKE ?)')
      params.push(`%${text}%`, `%${text}%`, `%${text}%`, `%${text}%`)
    }
    if (cursor) {
      const [afterSource, afterRef] = decodeCursor(cursor)
      filters.push('(source > ? OR (source = ? AND ref > ?))')
      params.push(afterSource, afterSource, afterRef)
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
    let rows = this.#db
      .prepare(`SELECT * FROM connector_index ${where} ORDER BY source, ref LIMIT ?`)
      .all(...params, limit + 1) as unknown as Row[]
    const errors: Record<string, string> = {}
    if (rows.length === 0 && !cursor && text.length >= 3) {
      const signal = AbortSignal.timeout(20_000)
      for (const adapter of wanted) {
        if (!adapter.search) continue
        try {
          const key = `${adapter.id}:${text.toLowerCase()}`
          let live = this.#liveSearches.get(key)
          if (!live) {
            const { promise, resolve } = Promise.withResolvers<{ items: IndexItem[]; error: string | null }>()
            this.#liveSearches.set(key, promise)
            live = promise
            void Promise.resolve()
              .then(() => adapter.search!(text, signal))
              .then((items) => resolve({ items, error: null }))
              .catch((error: unknown) => resolve({ items: [], error: error instanceof Error ? error.message : String(error) }))
              .finally(() => this.#liveSearches.delete(key))
          }
          const liveResult = await live
          if (liveResult.error) errors[adapter.id] = liveResult.error.slice(0, 300)
          this.#write(adapter.id, liveResult.items)
        } catch {
          // A failed live search still returns the (possibly empty) local page.
        }
      }
      rows = this.#db
        .prepare(`SELECT * FROM connector_index ${where} ORDER BY source, ref LIMIT ?`)
        .all(...params, limit + 1) as unknown as Row[]
    }
    const more = rows.length > limit
    const page = rows.slice(0, limit)
    const last = page[page.length - 1]
    return {
      items: page.map((row) => this.#view(row)),
      nextCursor: more && last ? encodeCursor(last.source, last.ref) : null,
      syncing: syncing || pulling,
      ...(Object.keys(errors).length > 0 ? { errors } : {}),
    }
  }

  /** Callable directly (admin retry, tests); never throws. */
  async sync(source: string): Promise<void> {
    const adapter = this.#adapters.get(source)
    if (!adapter) return
    if (this.#running.has(source)) return
    const state = this.#state(source)
    if (state.attempt_at && Date.now() - state.attempt_at < RETRY_MS) return
    this.#running.add(source)
    this.#save('INSERT INTO connector_source_state (source, attempt_at) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET attempt_at = excluded.attempt_at', source, Date.now())
    const abort = new AbortController()
    let done = false
    try {
      let next: SyncState | null = { cursor: state.cursor ?? undefined, ...(state.synced_at ? { since: source === 'mcp-official' ? state.synced_at - 10 * 60_000 : undefined } : {}) }
      if (source === 'mcp-github') next = { cursor: state.cursor ?? undefined }
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const result = await adapter.pull(next ?? {}, abort.signal)
        this.#write(source, result.items)
        this.#save('UPDATE connector_source_state SET cursor = ? WHERE source = ?', result.next?.cursor ?? null, source)
        if (!result.next) {
          done = true
          break
        }
        next = result.next
      }
      if (done) this.#save('UPDATE connector_source_state SET synced_at = ?, attempt_at = ?, cursor = NULL, error = NULL WHERE source = ?', Date.now(), Date.now(), source)
      else this.#save("UPDATE connector_source_state SET synced_at = 0, attempt_at = ? WHERE source = ?", Date.now(), source)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.#save('UPDATE connector_source_state SET error = ?, attempt_at = ? WHERE source = ?', message.slice(0, 500), Date.now(), source)
    } finally {
      this.#running.delete(source)
    }
  }

  /** Tests and admin tools seed rows without network. */
  put(source: string, entry: IndexItem): void {
    this.#write(source, [entry])
  }

  state(source: string): { synced_at: number | null; attempt_at: number | null; cursor: string | null; error: string | null } {
    return this.#state(source)
  }

  close(): void {
    this.#closed = true
    this.#http.close()
  }

  #save(sql: string, ...params: (string | number | null)[]): void {
    if (this.#closed) return
    try {
      this.#db.prepare(sql).run(...params)
    } catch {
      // The database closes with the app; an in-flight pull can finish first.
    }
  }

  #maybeSync(adapter: SourceAdapter): boolean {
    if (this.#running.has(adapter.id)) return true
    const state = this.#state(adapter.id)
    if (state.synced_at && Date.now() - state.synced_at < adapter.staleMs) return false
    if (state.attempt_at && Date.now() - state.attempt_at < RETRY_MS) return false
    void this.sync(adapter.id)
    return true
  }

  #state(source: string): { synced_at: number | null; attempt_at: number | null; cursor: string | null; error: string | null } {
    const row = this.#db.prepare('SELECT synced_at, attempt_at, cursor, error FROM connector_source_state WHERE source = ?').get(source) as
      | { synced_at: number | null; attempt_at: number | null; cursor: string | null; error: string | null }
      | undefined
    return row ?? { synced_at: null, attempt_at: null, cursor: null, error: null }
  }

  #write(source: string, entries: IndexItem[]): void {
    const https = (value: string): string => (/^https:\/\//.test(value) ? value : '')
    if (this.#closed) return
    const upsert = this.#db.prepare(
      `INSERT INTO connector_index
        (source, ref, title, subtitle, description, publisher, verified, license, repo_url, docs_url, icon_url, version, payload, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, ref) DO UPDATE SET title = excluded.title, subtitle = excluded.subtitle,
         description = excluded.description, publisher = excluded.publisher, verified = excluded.verified,
         license = excluded.license, repo_url = excluded.repo_url, docs_url = excluded.docs_url,
         icon_url = excluded.icon_url, version = excluded.version, payload = excluded.payload, updated_at = excluded.updated_at`,
    )
    const drop = this.#db.prepare('DELETE FROM connector_index WHERE source = ? AND ref = ?')
    for (const entry of entries) {
      if (entry.deleted) {
        drop.run(source, entry.ref)
        continue
      }
      try {
        if (entry.ref === '' || Buffer.byteLength(entry.ref) > 256) continue
        upsert.run(
          source,
          entry.ref,
          entry.title.slice(0, 160),
          entry.subtitle.slice(0, 240),
          entry.description.slice(0, 2_000),
          entry.publisher,
          entry.verified ? 1 : 0,
          entry.license,
          https(entry.repoUrl),
          https(entry.docsUrl),
          https(entry.iconUrl),
          entry.version,
          JSON.stringify(entry.payload).slice(0, 64 * 1024),
          Date.now(),
        )
      } catch {
        continue
      }
    }
  }

  #view(row: Row): IndexItem {
    return {
      source: row.source,
      ref: row.ref,
      title: row.title,
      subtitle: row.subtitle,
      description: row.description,
      publisher: row.publisher,
      verified: row.verified === 1,
      license: row.license,
      repoUrl: row.repo_url,
      docsUrl: row.docs_url,
      iconUrl: row.icon_url,
      version: row.version,
      payload: JSON.parse(row.payload) as unknown,
    }
  }
}

function encodeCursor(source: string, ref: string): string {
  return Buffer.from(`${source}\u0000${ref}`).toString('base64url')
}

function decodeCursor(cursor: string): [string, string] {
  const [source, ref] = Buffer.from(cursor, 'base64url').toString('utf8').split('\u0000')
  return [source ?? '', ref ?? '']
}
