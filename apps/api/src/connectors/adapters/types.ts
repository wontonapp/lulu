import type { IndexItem, InstallSpec } from '../types.js'

export interface SyncState {
  cursor?: string
  /** Incremental sync start, epoch ms. */
  since?: number
}

export interface PullResult {
  items: IndexItem[]
  next: SyncState | null
}

/** One source of market items. `pull` and `search` are the only networked parts. */
export interface SourceAdapter {
  readonly id: 'mcp-official' | 'mcp-github' | 'skill-anthropic' | 'skill-community' | 'skill-superpowers' | 'plugin-claude' | 'plugin-codex'
  /** How long a successful pull stays fresh. */
  readonly staleMs: number
  pull(state: SyncState, signal: AbortSignal): Promise<PullResult>
  /** Live search for a cold cache; optional. */
  search?(query: string, signal: AbortSignal): Promise<IndexItem[]>
  /** Pure mapping from an indexed item to what install would do. */
  resolve(item: IndexItem): InstallSpec | Promise<InstallSpec>
}

/** Everything a sync writes; keeps the index module ignorant of upstream shapes. */
export function item(
  source: string,
  ref: string,
  input: Partial<Omit<IndexItem, 'source' | 'ref'>> & Pick<IndexItem, 'title' | 'payload'>,
): IndexItem {
  return {
    source,
    ref,
    subtitle: '',
    description: '',
    publisher: '',
    verified: true,
    license: '',
    repoUrl: '',
    docsUrl: '',
    iconUrl: '',
    version: null,
    ...input,
  }
}

export function hostOfUrl(raw: string): string[] {
  try {
    return [new URL(raw).hostname]
  } catch {
    return []
  }
}
