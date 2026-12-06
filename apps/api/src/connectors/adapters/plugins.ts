import type { IndexItem, InstallField, InstallSpec } from '../types.js'
import { item, type PullResult, type SourceAdapter } from './types.js'

interface MarketEntry {
  name?: string
  description?: string
  source?: string | { path?: string; repo?: string }
  skills?: string[]
  category?: string
}

interface Market {
  plugins?: MarketEntry[]
}

interface Contents {
  tree?: { path?: string }[]
}

const SOURCES = [
  { id: 'plugin-claude', repo: 'anthropics/claude-plugins-official', listing: '.claude-plugin/marketplace.json' },
  { id: 'plugin-codex', repo: 'openai/plugins', listing: '.agents/plugins/marketplace.json' },
] as const

function pathOf(entry: MarketEntry): string {
  if (typeof entry.source === 'string') return entry.source.replace(/^\.\//, '')
  return (entry.source?.path ?? '').replace(/^\.\//, '')
}

/** Official Claude/Codex plugin marketplaces, split into skills and remote MCP. */
export class PluginsAdapter implements SourceAdapter {
  readonly id: 'plugin-claude' | 'plugin-codex'
  readonly staleMs = 24 * 60 * 60_000
  readonly #repo: string
  readonly #listing: string
  readonly #trees = new Map<string, string[]>()

  constructor(
    private readonly http: { json<T>(url: string, signal: AbortSignal): Promise<T> },
    source: (typeof SOURCES)[number],
  ) {
    this.id = source.id
    this.#repo = source.repo
    this.#listing = source.listing
  }

  async pull(_state: object, signal: AbortSignal): Promise<PullResult> {
    const market = await this.http.json<Market>(`https://raw.githubusercontent.com/${this.#repo}/main/${this.#listing}`, signal)
    const items: IndexItem[] = []
    for (const entry of market.plugins ?? []) {
      const path = pathOf(entry)
      if (!entry.name || !path) continue
      items.push(
        item(this.id, `${this.#repo}/${path}`, {
          title: entry.name,
          subtitle: this.#repo,
          description: entry.description ?? '',
          publisher: this.#repo.split('/')[0] ?? '',
          repoUrl: `https://github.com/${this.#repo}`,
          payload: { repo: this.#repo, path, name: entry.name },
        }),
      )
    }
    return { items, next: null }
  }

  async resolve(entry: IndexItem): Promise<InstallSpec> {
    const payload = entry.payload as { repo: string; path: string }
    const base = `https://raw.githubusercontent.com/${payload.repo}/main/${payload.path}`
    const items: InstallSpec[] = []
    const unsupported: string[] = []
    let manifest: { name?: string; mcpServers?: Record<string, { url?: string; type?: string }> } = {}
    try {
      manifest = await this.http.json(`${base}/.codex-plugin/plugin.json`, AbortSignal.timeout(20_000))
    } catch {
      try {
        manifest = await this.http.json(`${base}/.claude-plugin/plugin.json`, AbortSignal.timeout(20_000))
      } catch {
        manifest = {}
      }
    }
    const tree = await this.tree(payload.repo)
    const prefix = `${payload.path}/`
    for (const file of tree) {
      if (!file?.startsWith(prefix)) continue
      if (file.endsWith('/SKILL.md')) {
        items.push({
          kind: 'skill',
          git: { url: `https://github.com/${payload.repo}`, commit: '', subpath: file.split('/').slice(0, -1).join('/') },
          domains: ['github.com', 'raw.githubusercontent.com'],
          fields: [],
          version: null,
        })
      }
    }
    for (const server of Object.values(manifest.mcpServers ?? {})) {
      if (server.url) {
        const fields: InstallField[] = []
        items.push({ kind: 'mcp_remote', url: server.url, headers: {}, domains: [new URL(server.url).hostname], fields, version: null })
      } else {
        unsupported.push('本地 stdio 服务')
      }
    }
    for (const file of tree) if (file?.startsWith(prefix) && /\/(commands|agents)\//.test(file)) {
      if (!unsupported.includes('命令和子 Agent')) unsupported.push('命令和子 Agent')
    }
    if (manifest.name && !manifest.mcpServers) unsupported.push('插件钩子和主题')
    return {
      kind: 'bundle',
      items,
      unsupported,
      domains: [...new Set(items.flatMap((child) => child.domains))],
      fields: [],
    }
  }

  async tree(repo: string): Promise<string[]> {
    const cached = this.#trees.get(repo)
    if (cached) return cached
    const reply = await this.http.json<Contents>(`https://api.github.com/repos/${repo}/git/trees/main?recursive=1`, AbortSignal.timeout(30_000))
    const paths = (reply.tree ?? []).map((row) => row.path ?? '').filter(Boolean)
    this.#trees.set(repo, paths)
    return paths
  }
}
