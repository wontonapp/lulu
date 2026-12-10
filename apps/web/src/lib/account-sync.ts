// Account changes cross tabs: the tab that changed the session clears IDB and
// tells the others to drop only their memory. One transport per page:
// BroadcastChannel when available, the `storage` event as the fallback.
export type AccountEvent = { type: 'switch'; owner: string } | { type: 'logout' } | { type: 'unauthorized' }

const CHANNEL = 'atelier-account'
const STORAGE_KEY = 'atelier-account-event'

const channel = (): BroadcastChannel | null => {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
  } catch {
    return null
  }
}

const wire = channel()

export function publishAccount(event: AccountEvent): void {
  try {
    if (wire) wire.postMessage(event)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...event, id: `${Date.now()}-${Math.random()}` }))
  } catch {
    // private mode: this tab is still correct, others just do not hear it
  }
}

export function subscribeAccount(handler: (event: AccountEvent) => void): () => void {
  if (wire) {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as AccountEvent | null
      if (data?.type) handler(data)
    }
    wire.addEventListener('message', onMessage)
    return () => wire.removeEventListener('message', onMessage)
  }
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    try {
      const parsed = JSON.parse(event.newValue) as AccountEvent
      if (parsed?.type) handler(parsed)
    } catch {
      // another writer used the key for something else
    }
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
