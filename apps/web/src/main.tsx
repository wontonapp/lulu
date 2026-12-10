import './styles.css'

import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'

import { LinkRecovery } from '@/components/link-recovery'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'

import { onUnauthorized } from '@/lib/api'
// Loaded first so a reload or a back step that lands on an entry of a closed
// full-screen view moves on before any page shows; the views themselves load later.
import '@/lib/overlay-history'
import { publishAccount, subscribeAccount } from '@/lib/account-sync'
import { noteFailure, noteSuccess } from '@/lib/network'
import { CACHE_MAX_AGE, CACHE_OPTIONS, dropCache, persister, resetOwnerData, sameCacheOwner, setCacheOwner } from '@/lib/query-cache'
import { shouldRetry } from '@/lib/query-retry'

import { App } from './App'
import { registerServiceWorker } from './pwa'

// Every page is put in place by the app itself (features/chat/keep-place.ts);
// the browser putting back an old offset on a reload or Back would fight it.
history.scrollRestoration = 'manual'

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: shouldRetry,
      refetchOnWindowFocus: true,
      // Restored screens must outlive React Query's 5-minute default.
      gcTime: CACHE_MAX_AGE,
    },
    // Writes fire at once even while a probe runs; a failure stops there.
    mutations: { retry: false, networkMode: 'always' },
  },
  queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }),
  mutationCache: new MutationCache({ onError: (error) => noteFailure(error) }),
})

// A 401 anywhere means the session is gone; RequireAuth sends the user to /login.
// This tab owns the IndexedDB cleanup; the others only drop their memory.
const signOut = async (): Promise<void> => {
  await dropCache(client).catch(() => undefined)
  setCacheOwner(null)
  client.setQueryData(['me'], null)
  publishAccount({ type: 'unauthorized' })
}
onUnauthorized(() => void signOut())

// Somebody else may sign in on this browser (another tab, a cookie change):
// follow the account the cache is written for. Switches queue so a fast A→B→A
// cannot interleave their clears.
let ownerTask = Promise.resolve()
client.getQueryCache().subscribe((event) => {
  if (event.type !== 'updated' || event.query.queryKey[0] !== 'me') return
  if (event.query.state.status !== 'success') return
  const me = event.query.state.data as { id?: unknown } | null
  const next = typeof me?.id === 'string' ? me.id : null
  // Null is only "current" when there is no stale hint left to clear.
  const isCurrent = (): boolean => sameCacheOwner(next, persister.owner(), persister.snapshotOwner())
  if (isCurrent()) {
    persister.verify()
    return
  }
  ownerTask = ownerTask
    .then(async () => {
      if (isCurrent()) return
      await dropCache(client).catch(() => undefined)
      setCacheOwner(next)
      client.setQueryData(['me'], me ?? null)
      publishAccount(next ? { type: 'switch', owner: next } : { type: 'logout' })
    })
    .catch(() => undefined)
})

// Another tab changed the session: it already cleared IndexedDB, just reset
// this tab's memory. A switch keeps the new owner; logout/401 go to /login.
subscribeAccount((event) => {
  if (event.type === 'switch') {
    resetOwnerData(client, event.owner)
    void client.invalidateQueries({ queryKey: ['me'] })
  } else {
    resetOwnerData(client, null)
    client.setQueryData(['me'], null)
  }
})

// Phones come back from a tunnel or a dead spot: retry whatever failed.
window.addEventListener('online', () => void client.refetchQueries({ type: 'active' }))

// Lazy routes retry themselves (lib/retryable). No reload: offline a
// reload lands on the browser error page and loses the route.

if (import.meta.env.DEV) {
  ;(window as unknown as { __atelierClient?: QueryClient }).__atelierClient = client
}

const container = document.getElementById('root')
if (!container) throw new Error('#root missing from index.html')
// Keep the static boot eyes until React commits its first paint.

createRoot(container).render(
  <StrictMode>
    <PersistQueryClientProvider
      client={client}
      persistOptions={{ persister, ...CACHE_OPTIONS }}
    >
      {/* Concurrent transitions leave the old page mounted forever on lazy routes; the splash is fast. */}
      <LinkRecovery />
      <BrowserRouter useTransitions={false}>
        <App />
      </BrowserRouter>
    </PersistQueryClientProvider>
  </StrictMode>,
)

requestAnimationFrame(() => {
  document.documentElement.dataset.appReady = '1'
})

registerServiceWorker()

