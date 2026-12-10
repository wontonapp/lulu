import path from 'node:path'

import { segments } from '@atelier/storage'

import type { IndexItem, InstallSpec } from '../types.js'
import { item, type PullResult, type SourceAdapter } from './types.js'

const CONCURRENCY = 6
const MAX_SKILLS = 1_500
const FRONTMATTER_CHARS = 4_096

interface Fetcher {
  json<T>(url: string, signal: AbortSignal): Promise<T>
  text(url: string, signal: AbortSignal): Promise<string>
}

interface RepoOptions {
  id: 'skill-community' | 'skill-superpowers'
  repo: string
  /** Repo-wide license, used when a SKILL.md declares none. */
  license: string
  /** Marketplace JSON with `plugins[].skills[]`, when the repo has one. */
  manifest?: string
}

interface Manifest {
  plugins?: { name?: string; description?: string; skills?: string[] }[]
}

interface Tree {
  tree?: { path?: string }[]
}

interface Candidate {
  path: string
  fallback: string
}

/** First frontmatter block, parsed leniently: a broken file only loses its own text. */
export function frontmatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.slice(0, FRONTMATTER_CHARS))
  const fields: Record<string, string> = {}
  for (const line of (match?.[1] ?? '').split(/\r?\n/)) {
    const pair = /^([\w-]+):\s*(.*)$/.exec(line)
    if (pair) fields[pair[1] as string] = (pair[2] ?? '').replace(/^["']|["']$/g, '').slice(0, 1_024)
  }
  return fields
}

const CACHE_MS = 10 * 60_000
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

/** Repo-relative path with no empty, `.`, `..` or query/fragment segments. */
export function safePath(file: string): string | null {
  if (file.startsWith('/')) return null
  let parts: string[]
  try {
    parts = segments(file)
  } catch {
    return null
  }
  if (parts.length < 2) return null
  for (const part of parts) if (!SAFE_SEGMENT.test(part)) return null
  return parts.join('/')
}

/**
 * Skills mirrored in a public git repo. Paths come from the repo's own
 * marketplace file, or from every `skills/<name>/SKILL.md` when it has none.
 * The SKILL.md frontmatter supplies the name, description and license.
 */
export class SkillRepoAdapter implements SourceAdapter {
  readonly staleMs = 7 * 24 * 60 * 60_000
  readonly #options: RepoOptions
  readonly #trees = new Map<string, { at: number; files: string[] }>()
  readonly #manifests = new Map<string, { at: number; items: Candidate[] }>()

  constructor(private readonly http: Fetcher, options: RepoOptions) {
    this.id = options.id
    this.#options = options
  }

  readonly id: RepoOptions['id']

  async pull(_state: object, signal: AbortSignal): Promise<PullResult> {
    // A sync must see new listings, not the in-process view cache.
    this.#trees.delete(this.#options.repo)
    this.#manifests.delete(this.#options.repo)
    const candidates = await this.#candidates(signal)
    const items = await this.#inBatches(candidates, signal, (candidate) => this.#item(candidate, signal))
    return { items: items.filter((entry): entry is IndexItem => entry !== null), next: null }
  }

  async search(query: string, signal: AbortSignal): Promise<IndexItem[]> {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return []
    const candidates = await this.#candidates(signal)
    const matched = candidates.filter((candidate) => {
      const text = `${candidate.path} ${candidate.fallback}`.toLowerCase()
      return tokens.some((token) => text.includes(token))
    })
    const items = await this.#inBatches(matched.slice(0, 20), signal, (candidate) => this.#item(candidate, signal))
    return items.filter((entry): entry is IndexItem => entry !== null)
  }

  resolve(entry: IndexItem): InstallSpec {
    const file = (entry.payload as { path?: string }).path ?? ''
    return {
      kind: 'skill',
      git: { url: `https://github.com/${this.#options.repo}`, commit: '', subpath: path.posix.dirname(file) },
      domains: ['github.com', 'raw.githubusercontent.com'],
      fields: [],
      version: null,
    }
  }

  async #candidates(signal: AbortSignal): Promise<Candidate[]> {
    const fromManifest = await this.#manifest(signal)
    if (fromManifest.length > 0) return fromManifest.slice(0, MAX_SKILLS)
    const tree = await this.#tree(signal)
    const safe = tree.flatMap((file) => {
      const checked = safePath(file)
      return checked && /^[^/]+\/[^/]+\/SKILL\.md$/.test(checked) ? [checked] : []
    })
    return safe.slice(0, MAX_SKILLS).map((file) => ({ path: file, fallback: path.posix.basename(path.posix.dirname(file)) }))
  }

  async #manifest(signal: AbortSignal): Promise<Candidate[]> {
    if (!this.#options.manifest) return []
    const cached = this.#manifests.get(this.#options.repo)
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.items
    const listing = await this.http.json<Manifest>(`https://raw.githubusercontent.com/${this.#options.repo}/main/${this.#options.manifest}`, signal)
    const seen = new Set<string>()
    const out: Candidate[] = []
    for (const plugin of listing.plugins ?? []) {
      for (const raw of plugin.skills ?? []) {
        const dir = raw.replace(/^\.\//, '').replace(/\/$/, '')
        const file = safePath(`${dir}/SKILL.md`)
        if (!file || seen.has(file)) continue
        seen.add(file)
        out.push({ path: file, fallback: plugin.description ?? '' })
      }
    }
    this.#manifests.set(this.#options.repo, { at: Date.now(), items: out })
    return out
  }

  async #tree(signal: AbortSignal): Promise<string[]> {
    const cached = this.#trees.get(this.#options.repo)
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.files
    const reply = await this.http.json<Tree>(`https://api.github.com/repos/${this.#options.repo}/git/trees/main?recursive=1`, signal)
    const files = (reply.tree ?? []).map((row) => row.path ?? '').filter(Boolean)
    this.#trees.set(this.#options.repo, { at: Date.now(), files })
    return files
  }

  async #item(candidate: Candidate, signal: AbortSignal): Promise<IndexItem | null> {
    let fields: Record<string, string> = {}
    try {
      fields = frontmatter(await this.http.text(`https://raw.githubusercontent.com/${this.#options.repo}/main/${candidate.path}`, signal))
    } catch {
      // The listing still knows the path; keep the entry with its fallback text.
    }
    const dir = path.posix.dirname(candidate.path)
    const title = fields.name?.trim() || path.posix.basename(dir)
    return item(this.id, candidate.path, {
      title,
      subtitle: dir,
      description: fields.description?.trim() || candidate.fallback,
      publisher: this.#options.repo.split('/')[0] ?? '',
      license: fields.license?.trim() || this.#options.license,
      repoUrl: `https://github.com/${this.#options.repo}`,
      payload: { path: candidate.path },
    })
  }

  async #inBatches<T, R>(rows: T[], signal: AbortSignal, map: (row: T) => Promise<R>): Promise<R[]> {
    const out: R[] = []
    for (let start = 0; start < rows.length; start += CONCURRENCY) {
      const batch = await Promise.all(rows.slice(start, start + CONCURRENCY).map((row) => map(row).catch(() => null as R)))
      out.push(...batch)
      if (signal.aborted) break
    }
    return out
  }
}
