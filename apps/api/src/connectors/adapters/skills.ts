import type { IndexItem, InstallSpec } from '../types.js'
import { item, type PullResult, type SourceAdapter } from './types.js'

const REPO = 'anthropics/skills'
const MARKETPLACE = `https://raw.githubusercontent.com/${REPO}/main/.claude-plugin/marketplace.json`

interface Marketplace {
  plugins?: { name?: string; description?: string; skills?: string[] }[]
}

/** Official Anthropic example skills, listed by their own marketplace file. */
export class SkillsAdapter implements SourceAdapter {
  readonly id = 'skill-anthropic' as const
  readonly staleMs = 7 * 24 * 60 * 60_000

  constructor(private readonly http: { json<T>(url: string, signal: AbortSignal): Promise<T> }) {}

  async pull(_state: object, signal: AbortSignal): Promise<PullResult> {
    const listing = await this.http.json<Marketplace>(MARKETPLACE, signal)
    const items: IndexItem[] = []
    for (const plugin of listing.plugins ?? []) {
      for (const path of plugin.skills ?? []) {
        const clean = path.replace(/^\.\//, '')
        items.push(
          item('skill-anthropic', clean, {
            title: clean.split('/').slice(-1)[0] ?? clean,
            subtitle: plugin.name ?? '',
            description: plugin.description ?? '',
            publisher: 'Anthropic',
            repoUrl: `https://github.com/${REPO}`,
            payload: { path: clean },
          }),
        )
      }
    }
    return { items, next: null }
  }

  resolve(entry: IndexItem): InstallSpec {
    const path = (entry.payload as { path?: string }).path ?? ''
    return {
      kind: 'skill',
      git: { url: `https://github.com/${REPO}`, commit: '', subpath: path },
      domains: ['github.com', 'raw.githubusercontent.com'],
      fields: [],
      version: null,
    }
  }
}
