import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'

import { historyCount, rememberHistory } from '../src/features/suggest/composer/history-store'

const input = { chatKind: 'main' as const, chatId: 'c', projectId: null }

function openRaw(user: string): Promise<IDBDatabase> {
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>()
  const request = indexedDB.open(`atelier.suggest.history.${user}`)
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
  return promise
}

async function putRaw(user: string, rows: { text: string; useCount: number; lastUsedAt: number }[]): Promise<void> {
  const db = await openRaw(user)
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const transaction = db.transaction('entries', 'readwrite')
  transaction.oncomplete = () => resolve()
  transaction.onerror = () => reject(transaction.error)
  const store = transaction.objectStore('entries')
  for (const row of rows) store.put({ ...row, scopes: [], prevHashes: [] })
  return promise
}

describe('history maintenance on IndexedDB', () => {
  it('continues the cursor past the first expired row and keeps the cap', async () => {
    await rememberHistory('prune', { ...input, text: '先来一条占住库' })
    const old = Date.now() - 91 * 24 * 60 * 60_000
    await putRaw('prune', [
      { text: '过期一', useCount: 1, lastUsedAt: old },
      { text: '过期二', useCount: 1, lastUsedAt: old + 1 },
      { text: '过期三', useCount: 1, lastUsedAt: old + 2 },
    ])
    const many = Array.from({ length: 2_005 }, (_, index) => ({ text: `批量 ${index}`, useCount: 1, lastUsedAt: Date.now() - index }))
    await putRaw('prune', many)
    await rememberHistory('prune', { ...input, text: '再来一条触发清理' })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(await historyCount('prune')).toBeLessThanOrEqual(2_000)
    const db = await openRaw('prune')
    const { promise, resolve } = Promise.withResolvers<unknown>()
    const request = db.transaction('entries', 'readonly').objectStore('entries').get('过期二')
    request.onsuccess = () => resolve(request.result)
    expect(await promise).toBeUndefined()
  })
})
