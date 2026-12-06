import './styles.css'

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'

import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { onUnauthorized } from '@/lib/api'
import { shouldRetry } from '@/lib/query-retry'
import { ThemeProvider } from '@/lib/theme'

import { App } from './App'
import { registerServiceWorker } from './pwa'

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: shouldRetry,
      refetchOnWindowFocus: true,
    },
  },
  queryCache: new QueryCache(),
  mutationCache: new MutationCache(),
})

// A 401 anywhere means the session is gone; RequireAuth sends the user to /login.
onUnauthorized(() => {
  client.setQueryData(['me'], null)
})

// Phones come back from a tunnel or a dead spot: retry whatever failed.
window.addEventListener('online', () => void client.refetchQueries({ type: 'active' }))

// Lazy routes retry themselves (components/lazy-route). No reload: offline a
// reload lands on the browser error page and loses the route.

const container = document.getElementById('root')
if (!container) throw new Error('#root missing from index.html')
// Keep the static boot eyes until React commits its first paint.

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider delayDuration={300}>
          <BrowserRouter>
            <App />
          </BrowserRouter>
          <Toaster position="top-center" offset={{ top: 100 }} mobileOffset={{ top: 100 }} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)

registerServiceWorker()

// A notification click focuses this tab and asks it to open the task.
navigator.serviceWorker?.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as { type?: unknown; url?: unknown } | null
  if (data?.type !== 'push-open' || typeof data.url !== 'string') return
  const url = new URL(data.url, window.location.origin)
  if (url.origin === window.location.origin) window.location.assign(url.pathname + url.search)
})
