import { toast } from 'sonner'
import { registerSW } from 'virtual:pwa-register'

const CHECK_EVERY = 30 * 60_000
const CHECK_AFTER_VISIBLE = 5 * 60_000

/**
 * Registers the generated service worker, checks for a new build while the tab
 * stays open, and offers a reload once one is waiting.
 * Waits for load plus a short pause so its precache does not compete with the
 * shell on a slow phone connection.
 */
export function registerServiceWorker(): void {
  if (import.meta.env.DEV) return
  const start = (): void => {
    setTimeout(() => {
      let update: ((reload?: boolean) => Promise<void>) | null = null
      update = registerSW({
        immediate: true,
        onNeedRefresh: () => {
          toast('有新版本', {
            description: '刷新一下，用上新发布的页面。',
            duration: Infinity,
            action: { label: '刷新', onClick: () => void update?.(true) },
          })
        },
        onRegisteredSW: (_url, registration) => {
          if (!registration) return
          let last = Date.now()
          const check = (): void => {
            last = Date.now()
            void registration.update()
          }
          setInterval(() => {
            if (document.visibilityState === 'visible') check()
          }, CHECK_EVERY)
          // A tab parked in the background misses the timer; look again when it returns.
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && Date.now() - last > CHECK_AFTER_VISIBLE) check()
          })
        },
      })
    }, 3000)
  }
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}
