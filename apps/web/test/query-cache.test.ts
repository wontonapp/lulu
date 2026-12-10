// @vitest-environment jsdom
import { QueryClient, type Query } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createCachePersister, CACHE_BUSTER, dropCache, sameCacheOwner, shouldPersist, type CachePersister } from '../src/lib/query-cache'

const query = (key: unknown[], status: string, fetchStatus = 'idle'): Query => ({ queryKey: key, state: { status, fetchStatus } }) as unknown as Query

interface Store {
  data: Map<string, string>
  fail: boolean
}

function memory(): { store: Store; storage: Parameters<typeof createCachePersister>[0]['storage'] } {
  const store: Store = { data: new Map(), fail: false }
  return {
    store,
    storage: {
      get: async (key) => (store.fail ? Promise.reject(new Error('bad idb')) : (store.data.get(key) ?? null)),
      set: async (key, value) => {
        if (store.fail) throw new Error('bad idb')
        store.data.set(key, value)
      },
      del: async (key) => {
        if (store.fail) throw new Error('bad idb')
        store.data.delete(key)
      },
      keys: async () => {
        if (store.fail) throw new Error('bad idb')
        return [...store.data.keys()]
      },
    },
  }
}

const snapshot = (mark: string) => ({ timestamp: Date.now(), buster: CACHE_BUSTER, clientState: { mutations: [], queries: [{ queryKey: ['task'], state: { data: mark } }] } }) as never

function persisterFor(store: Parameters<typeof createCachePersister>[0]['storage']): CachePersister {
  return createCachePersister({ storage: store, throttleMs: 20 })
}

const hint = (value: string | null): void => {
  if (value === null) localStorage.removeItem('atelier-query-owner')
  else localStorage.setItem('atelier-query-owner', value)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('cache owner comparison', () => {
  it('keeps null non-current while an old hint remains', () => {
    expect(sameCacheOwner('u1', 'u1', 'u1')).toBe(true)
    expect(sameCacheOwner(null, null, 'alice')).toBe(false)
    expect(sameCacheOwner(null, null, null)).toBe(true)
    expect(sameCacheOwner('u2', 'u1', 'u1')).toBe(false)
  })
})

describe('query cache', () => {
  it('persists only settled conversation queries', () => {
    expect(shouldPersist(query(['round-history', 't1'], 'success'))).toBe(true)
    expect(shouldPersist(query(['task', 't1'], 'success'))).toBe(true)
    expect(shouldPersist(query(['task-messages', 't1'], 'success'))).toBe(true)
    expect(shouldPersist(query(['round-history', 't1'], 'pending'))).toBe(false)
    expect(shouldPersist(query(['round-history', 't1'], 'success', 'fetching'))).toBe(false)
    expect(shouldPersist(query(['tasks'], 'success'))).toBe(false)
    expect(shouldPersist(query(['me'], 'success'))).toBe(false)
  })

  it('restores the hinted snapshot before /me answers and stays unverified', async () => {
    const { store, storage } = memory()
    store.data.set('atelier-query:alice', JSON.stringify(snapshot('alice task')))
    hint('alice')
    const cache = persisterFor(storage)
    const restored = await cache.restoreClient()
    expect((restored?.clientState.queries[0]?.state as { data?: string }).data).toBe('alice task')
    expect(cache.owner()).toBe('alice')
    expect(cache.verified()).toBe(false)
    expect(cache.restored()).toBe(true)
  })

  it('does not write before /me verified the account', async () => {
    const { store, storage } = memory()
    store.data.set('atelier-query:alice', JSON.stringify(snapshot('alice task')))
    hint('alice')
    const cache = persisterFor(storage)
    await cache.restoreClient()
    cache.persistClient(snapshot('too early'))
    await vi.advanceTimersByTimeAsync(100)
    expect(store.data.get('atelier-query:alice')).toContain('alice task')
    cache.verify()
    cache.persistClient(snapshot('after verify'))
    await vi.advanceTimersByTimeAsync(100)
    expect(store.data.get('atelier-query:alice')).toContain('after verify')
  })

  it('writes a queued snapshot under the account it was taken for', async () => {
    const { store, storage } = memory()
    hint('alice')
    const cache = persisterFor(storage)
    await cache.restoreClient()
    cache.verify()
    cache.persistClient(snapshot('alice-task'))
    cache.setOwner('bob')
    await vi.advanceTimersByTimeAsync(100)
    expect(store.data.get('atelier-query:alice')).toContain('alice-task')
    expect(store.data.has('atelier-query:bob')).toBe(false)
  })

  it('cancels a throttled write before deleting on logout', async () => {
    const { store, storage } = memory()
    hint('alice')
    const cache = persisterFor(storage)
    await cache.restoreClient()
    cache.verify()
    cache.persistClient(snapshot('after'))
    await cache.removeClient()
    await vi.advanceTimersByTimeAsync(100)
    expect(store.data.has('atelier-query:alice')).toBe(false)
  })

  it('drops the owner so a clear during removal cannot write the key back', async () => {
    const { store, storage } = memory()
    hint('alice')
    const cache = persisterFor(storage)
    await cache.restoreClient()
    await cache.removeClient()
    expect(cache.owner()).toBe(null)
    cache.persistClient(snapshot('after clear'))
    await vi.advanceTimersByTimeAsync(100)
    expect(store.data.has('atelier-query:alice')).toBe(false)
  })

  it('throws away a restore whose account changed while reading disk', async () => {
    const { store, storage } = memory()
    store.data.set('atelier-query:alice', JSON.stringify(snapshot('alice task')))
    hint('alice')
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const realGet = storage.get
    storage.get = async (key) => {
      entered.resolve()
      await gate.promise
      return realGet(key)
    }
    const cache = persisterFor(storage)
    const restoring = cache.restoreClient()
    await entered.promise
    cache.setOwner('bob')
    gate.resolve()
    expect(await restoring).toBeUndefined()
    expect(cache.owner()).toBe('bob')
  })

  it('drops an expired snapshot itself without forgetting the account', async () => {
    const { store, storage } = memory()
    const old = snapshot('old')
    ;(old as unknown as { timestamp: number }).timestamp = Date.now() - 48 * 60 * 60_000
    store.data.set('atelier-query:alice', JSON.stringify(old))
    hint('alice')
    const cache = persisterFor(storage)
    expect(await cache.restoreClient()).toBeUndefined()
    expect(cache.owner()).toBe('alice')
    expect(localStorage.getItem('atelier-query-owner')).toBe('alice')
    expect(store.data.has('atelier-query:alice')).toBe(false)
  })

  it('drops a snapshot from another cache buster', async () => {
    const { store, storage } = memory()
    const stale = snapshot('old')
    ;(stale as unknown as { buster: string }).buster = 'previous'
    store.data.set('atelier-query:alice', JSON.stringify(stale))
    hint('alice')
    const cache = persisterFor(storage)
    expect(await cache.restoreClient()).toBeUndefined()
    expect(store.data.has('atelier-query:alice')).toBe(false)
  })

  it('notifies subscribers on every state change', async () => {
    const { storage } = memory()
    const cache = persisterFor(storage)
    let seen = 0
    cache.subscribe(() => { seen += 1 })
    cache.adopt('alice')
    expect(seen).toBe(1)
    cache.setOwner('bob')
    expect(seen).toBe(2)
    await cache.removeClient()
    expect(seen).toBe(3)
    await cache.clearAll()
    expect(seen).toBe(4)
  })

  it('snapshots only the newest history page and no running round', async () => {
    const { store, storage } = memory()
    hint('alice')
    const cache = persisterFor(storage)
    await cache.restoreClient()
    cache.verify()
    const client = {
      timestamp: Date.now(),
      buster: CACHE_BUSTER,
      clientState: {
        mutations: [],
        queries: [
          {
            queryKey: ['round-history', 't1'],
            state: {
              status: 'success',
              data: {
                pages: [
                  { rounds: [{ id: 'run', status: 'running' }, { id: 'done', status: 'done' }] },
                  { rounds: [{ id: 'old', status: 'done' }] },
                ],
                pageParams: [undefined, 'older'],
              },
            },
          },
        ],
      },
    } as never
    cache.persistClient(client)
    await vi.advanceTimersByTimeAsync(100)
    const saved = JSON.parse(store.data.get('atelier-query:alice') ?? '{}') as { clientState: { queries: { state: { data: { pages: { rounds: { id: string }[] }[]; pageParams?: unknown[] } } }[] } }
    const data = saved.clientState.queries[0]!.state.data
    expect(data.pages).toHaveLength(1)
    expect(data.pages[0]!.rounds.map((round) => round.id)).toEqual(['done'])
    expect(data.pageParams).toEqual([null])
  })

  it('clearAll drops every account key and the hint', async () => {
    const { store, storage } = memory()
    store.data.set('atelier-query:alice', JSON.stringify(snapshot('a')))
    store.data.set('atelier-query:bob', JSON.stringify(snapshot('b')))
    localStorage.setItem('atelier-query-owner', 'alice')
    const cache = persisterFor(storage)
    await cache.restoreClient()
    await cache.clearAll()
    expect([...store.data.keys()].filter((key) => key.startsWith('atelier-query:'))).toEqual([])
    expect(localStorage.getItem('atelier-query-owner')).toBe(null)
    expect(cache.owner()).toBe(null)
  })

  it('adopt takes an account without touching storage', async () => {
    const { store, storage } = memory()
    store.data.set('atelier-query:bob', JSON.stringify(snapshot('b')))
    localStorage.setItem('atelier-query-owner', 'bob')
    const cache = persisterFor(storage)
    cache.adopt('bob')
    expect(cache.owner()).toBe('bob')
    expect(cache.verified()).toBe(true)
    expect(store.data.has('atelier-query:bob')).toBe(true)
    expect(localStorage.getItem('atelier-query-owner')).toBe('bob')
  })

  it('does not null the owner when a login lands during clearAll', async () => {
    const { store, storage } = memory()
    store.data.set('atelier-query:alice', JSON.stringify(snapshot('alice task')))
    hint('alice')
    const deleting = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const realDel = storage.del
    storage.del = async (key) => {
      entered.resolve()
      await deleting.promise
      await realDel(key)
    }
    const cache = persisterFor(storage)
    const clearing = cache.clearAll()
    await entered.promise
    cache.setOwner('bob')
    deleting.resolve()
    await clearing
    expect(cache.owner()).toBe('bob')
    expect(localStorage.getItem('atelier-query-owner')).toBe('bob')
  })

  it('keeps working when site storage is unavailable', async () => {
    const { store, storage } = memory()
    store.fail = true
    const cache = persisterFor(storage)
    expect(await cache.restoreClient()).toBeUndefined()
    cache.setOwner('alice')
    expect(() => cache.persistClient(snapshot('x'))).not.toThrow()
    await vi.advanceTimersByTimeAsync(100)
    await expect(cache.removeClient()).resolves.toBeUndefined()
  })

  it('clears the memory cache after deleting the snapshot', async () => {
    const client = new QueryClient()
    client.setQueryData(['task', 't1'], { task: {} })
    await dropCache(client)
    expect(client.getQueryData(['task', 't1'])).toBeUndefined()
  })
})
