import { dropKept } from '@/lib/kept'
import { forgetImages } from '@/components/cat-head/blur'
import { forgetDownloads } from '@/lib/download'
import { useIsRestoring, type Query, type QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { PersistedClient, Persister } from '@tanstack/query-persist-client-core'
import { del, get, keys, set } from 'idb-keyval'

/** One day of conversation cache; older than the model's own context anyway. */
export const CACHE_MAX_AGE = 86_400_000
/** Persisted field shapes changed: a new value drops yesterday's snapshots. */
export const CACHE_BUSTER = 'r47-2'
// Screens that paint before the network answers.
const CACHED: Record<string, true> = { 'agent-overview': true, task: true, 'round-history': true, 'task-messages': true }

export function shouldPersist(query: Query): boolean {
  const kind = query.queryKey[0]
  // A snapshot taken mid-refetch would restore as "fetching" and the mount
  // refetch then never starts; only settled snapshots are written.
  return typeof kind === 'string' && CACHED[kind] === true && query.state.status === 'success' && query.state.fetchStatus === 'idle'
}

export interface CacheStorage {
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string) => Promise<void>
  del: (key: string) => Promise<void>
  keys: () => Promise<string[]>
}

export interface CacheDeps {
  storage: CacheStorage
  throttleMs?: number
}

export interface CachePersister extends Persister {
  /** Set the account; `verified` is false while a restored snapshot awaits `/me`. */
  setOwner: (userId: string | null, verified?: boolean) => void
  /** The account this tab last wrote for, once known. */
  owner: () => string | null
  /** Snapshot owner to try on the next restore, read synchronously from the hint. */
  snapshotOwner: () => string | null
  /** `/me` named the same account: writes may start. */
  verify: () => void
  /** Take an account without touching IndexedDB (another tab already cleared it). */
  adopt: (userId: string | null) => void
  /** Warned snapshot was painted this session; boot syncs are for these only. */
  restored: () => boolean
  verified: () => boolean
  /** Forget an account's snapshot now and stop pointing at it (defaults to the current one). */
  removeClient: (owner?: string | null) => Promise<void>
  /** Drop every `atelier-query:*` key and the hint; the initiating tab calls this. */
  clearAll: () => Promise<void>
  /** A restore is still on its way; the network must not race it. */
  loading: () => boolean
  subscribe: (listener: () => void) => () => void
}

const keyFor = (owner: string | null): string => `atelier-query:${owner ?? 'anon'}`
const HINT = 'atelier-query-owner'
const hint = (): string | null => {
  try {
    return localStorage.getItem(HINT)
  } catch {
    return null
  }
}

/**
 * Cache is kept per account. The hint names the last account synchronously so a
 * snapshot can paint before `/me`; writes wait for verification. A removal
 * cancels the pending write before it deletes, so it cannot resurrect a logout.
 */
export function createCachePersister(deps: CacheDeps): CachePersister {
  const throttle = deps.throttleMs ?? 1_000
  let current: string | null = null
  // Restored from disk but `/me` has not confirmed the account yet.
  let verified = false
  let restored = false
  let queued: { client: PersistedClient; owner: string } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let writing: Promise<void> = Promise.resolve()
  let restoring = false
  // Every explicit owner change invalidates an in-flight restore's answer.
  let epoch = 0
  const listeners = new Set<() => void>()
  const emit = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const drain = async (): Promise<void> => {
    timer = null
    const snapshot = queued
    queued = null
    if (!snapshot) return
    const key = keyFor(snapshot.owner)
    // Snapshot only the newest history page and no half-run round: older pages
    // are re-fetched on scroll, a running round comes from the stream again.
    const copy = structuredClone(snapshot.client)
    for (const query of copy.clientState.queries) {
      if (query.queryKey[0] !== 'round-history') continue
      const data = query.state.data as { pages?: { rounds?: { status?: string }[] }[]; pageParams?: unknown[] } | undefined
      if (!data?.pages) continue
      data.pages = data.pages.slice(0, 1)
      if (Array.isArray(data.pageParams)) data.pageParams = data.pageParams.slice(0, 1)
      for (const page of data.pages) page.rounds = page.rounds?.filter((round) => round.status !== 'running')
    }
    const text = JSON.stringify(copy)
    writing = writing.then(() => deps.storage.set(key, text)).catch(() => undefined)
    await writing
  }

  const resetWrite = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    queued = null
  }

  return {
    persistClient: (client) => {
      // Before `/me`: writes belong to the previous account, not this request.
      if (!current || !verified) return
      queued = { client, owner: current }
      if (!timer) timer = setTimeout(() => void drain(), throttle)
    },
    restoreClient: async () => {
      restoring = true
      emit()
      const gen = epoch
      try {
        // Do not wait for `/me`: the hint names the snapshot to paint now.
        // Verification happens in the app and turns writes on.
        const owner = hint()
        if (!owner) return undefined
        current = owner
        verified = false
        const raw = await deps.storage.get(keyFor(owner)).catch(() => null)
        if (epoch !== gen || current !== owner || !raw) return undefined
        let parsed: PersistedClient
        try {
          parsed = JSON.parse(raw) as PersistedClient
        } catch {
          return undefined
        }
        if (Date.now() - parsed.timestamp > CACHE_MAX_AGE || parsed.buster !== CACHE_BUSTER) {
          await deps.storage.del(keyFor(owner)).catch(() => undefined)
          return undefined
        }
        restored = true
        return parsed
      } finally {
        restoring = false
        emit()
      }
    },
    removeClient: async (ownerArg) => {
      epoch += 1
      const owner = ownerArg === undefined ? (current ?? hint()) : ownerArg
      current = null
      verified = false
      resetWrite()
      try {
        localStorage.removeItem(HINT)
      } catch {
        // private mode
      }
      emit()
      await writing.catch(() => undefined)
      if (owner) await deps.storage.del(keyFor(owner)).catch(() => undefined)
    },
    clearAll: async () => {
      epoch += 1
      current = null
      verified = false
      restored = false
      resetWrite()
      try {
        localStorage.removeItem(HINT)
      } catch {
        // private mode
      }
      emit()
      await writing.catch(() => undefined)
      const all = await deps.storage.keys().catch(() => [] as string[])
      await Promise.all(all.filter((key) => key.startsWith('atelier-query:')).map((key) => deps.storage.del(key).catch(() => undefined)))
    },
    setOwner: (userId, isVerified = true) => {
      epoch += 1
      current = userId
      verified = Boolean(userId) && isVerified
      if (!userId) restored = false
      try {
        if (userId) localStorage.setItem(HINT, userId)
        else localStorage.removeItem(HINT)
      } catch {
        // Private mode: the next restore just cannot start offline.
      }
      emit()
    },
    adopt: (userId) => {
      epoch += 1
      current = userId
      verified = userId !== null
      restored = false
      emit()
    },
    verify: () => {
      if (!current || verified) return
      verified = true
      emit()
    },
    snapshotOwner: hint,
    owner: () => current,
    verified: () => verified,
    restored: () => restored,
    loading: () => restoring,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

// jsdom and privacy mode have no usable IndexedDB; the in-memory cache still works.
const hasIndex = (): boolean => {
  try {
    return typeof indexedDB !== 'undefined'
  } catch {
    return false
  }
}

// jsdom, privacy mode and evicted quotas all reject; the memory cache remains.
const browserStorage: CacheStorage = {
  get: async (key) => {
    if (!hasIndex()) return null
    return (await get<string>(key).catch(() => null)) ?? null
  },
  set: async (key, value) => {
    if (!hasIndex()) return
    await set(key, value).catch(() => undefined)
  },
  del: async (key) => {
    if (!hasIndex()) return
    await del(key).catch(() => undefined)
  },
  keys: async () => {
    if (!hasIndex()) return []
    return (await keys().catch(() => [])) as string[]
  },
}

export const persister = createCachePersister({ storage: browserStorage })

/** Restore options: both stores take the same TTL, buster and filter. */
export const CACHE_OPTIONS = {
  maxAge: CACHE_MAX_AGE,
  buster: CACHE_BUSTER,
  dehydrateOptions: { shouldDehydrateQuery: shouldPersist },
} as const

export function clearLocalChatState(): void {
  dropKept()
  try {
    const names = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index))
    for (const name of names) {
      if (name && (name.startsWith('atelier.pending.') || name.startsWith('atelier.draft.'))) sessionStorage.removeItem(name)
    }
  } catch {
    // Private mode: nothing persisted anyway.
  }
}

/** The initiating tab: cancel, forget every account's snapshot and the hint. */
export async function dropCache(client: QueryClient): Promise<void> {
  clearLocalChatState()
  forgetImages()
  forgetDownloads()
  client.cancelQueries()
  client.clear()
  await persister.clearAll()
}

/** Another tab already cleared IndexedDB: only reset this tab's memory. */
export function resetOwnerData(client: QueryClient, owner: string | null): void {
  clearLocalChatState()
  forgetImages()
  forgetDownloads()
  client.cancelQueries()
  client.clear()
  persister.adopt(owner)
}

export const setCacheOwner = persister.setOwner

/** `/me` still names the account this tab shows. A stale hint keeps a null
 * answer from counting as current. */
export function sameCacheOwner(next: string | null, owner: string | null, hinted: string | null): boolean {
  return next === owner && !(next === null && hinted !== null)
}

/** `/me` confirmed the snapshot owner; background reads may start. */
export function useCacheVerified(): boolean {
  return useSyncExternalStore(persister.subscribe, persister.verified, () => false)
}

/** A snapshot was painted from disk this session (boot syncs are for these). */
export function useCacheRestored(): boolean {
  return useSyncExternalStore(persister.subscribe, persister.restored, () => false)
}

/** The account the tab is currently showing. */
export function useCacheOwner(): string | null {
  return useSyncExternalStore(persister.subscribe, persister.owner, () => null)
}

/** Restore is in flight: hold network reads so a cached screen paints first. */
export function useCacheRestoring(): boolean {
  return useSyncExternalStore(persister.subscribe, persister.loading, () => false)
}

/** Offline with a snapshot on hand: paint it instead of waiting out restore. */
export function useRestoringGate(): boolean {
  // Both are called every render; `||` alone would skip the second hook.
  const fromProvider = useIsRestoring()
  const fromPersister = useCacheRestoring()
  return fromProvider || fromPersister
}
