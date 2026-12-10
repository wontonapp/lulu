/** IndexedDB upload queue, one store with a userId index; blobs survive reloads. */
export interface UploadItem {
  id: string
  userId: string
  clientId: string
  taskId: string
  name: string
  sourceName: string
  size: number
  mime: string
  sha256: string
  transform: string
  state: 'queued' | 'preparing' | 'uploading' | 'done' | 'failed'
  offset: number
  uploadUrl?: string
  storedPath?: string
  attempts: number
  error?: string
  blob: Blob
}

const DB = 'atelier-uploads'
const STORE = 'items'
const memory = new Map<string, UploadItem>()

async function open(): Promise<IDBDatabase> {
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>()
  const request = indexedDB.open(DB, 1)
  request.onupgradeneeded = () => {
    const db = request.result
    const store = db.createObjectStore(STORE, { keyPath: 'id' })
    store.createIndex('userId', 'userId')
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
  return promise
}

async function tx<T>(work: (store: IDBObjectStore) => Promise<T> | T): Promise<T> {
  const db = await open()
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const transaction = db.transaction(STORE, 'readwrite')
  const result = work(transaction.objectStore(STORE))
  transaction.oncomplete = () => resolve(result as T)
  transaction.onerror = () => reject(transaction.error)
  transaction.onabort = () => reject(transaction.error)
  return promise
}

export const putUpload = (item: UploadItem): Promise<void> => typeof indexedDB === 'undefined' ? (memory.set(item.id, item), Promise.resolve()) : tx(async (store) => { store.put(item) })
export const getUpload = (id: string): Promise<UploadItem | undefined> =>
  typeof indexedDB === 'undefined' ? Promise.resolve(memory.get(id)) :
  tx(async (store) => {
    const { promise, resolve } = Promise.withResolvers<UploadItem | undefined>()
    const request = store.get(id)
    request.onsuccess = () => resolve(request.result as UploadItem | undefined)
    return promise
  })
export const deleteUpload = (id: string): Promise<void> => typeof indexedDB === 'undefined' ? (memory.delete(id), Promise.resolve()) : tx((store) => { store.delete(id) })
export const clearUploads = (userId: string): Promise<void> =>
  typeof indexedDB === 'undefined' ? (memory.forEach((one, id) => { if (one.userId === userId) memory.delete(id) }), Promise.resolve()) :
  tx(async (store) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    const request = store.index('userId').openKeyCursor(IDBKeyRange.only(userId))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return resolve()
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
    await promise
  })
export const listUploads = (userId: string): Promise<UploadItem[]> =>
  typeof indexedDB === 'undefined' ? Promise.resolve([...memory.values()].filter((one) => one.userId === userId)) :
  tx(async (store) => {
    const { promise, resolve } = Promise.withResolvers<UploadItem[]>()
    const request = store.index('userId').getAll(IDBKeyRange.only(userId))
    request.onsuccess = () => resolve(request.result as UploadItem[])
    return promise
  })
