import { toast } from 'sonner'
import { registerSW } from 'virtual:pwa-register'

import { isMissingChunk, isPageBusy, recoveryClaimed, recoverMissingChunk } from '@/lib/chunk-recovery'

const CHECK_EVERY = 10 * 60_000
const CHECK_AFTER_VISIBLE = 60_000
const ONLINE_COOLDOWN = 15_000
const BUSY_POLL = 2_000
const RELOAD_GUARD = 60_000
const RELOAD_MARK = 'atelier.sw-reload'

/**
 * Registers the generated service worker and checks for a new build while the
 * tab stays open. An idle page activates the waiting worker and reloads itself;
 * a draft, upload or recording holds the reload until it is safe.
 * Waits for load plus a short pause so its precache does not compete with the
 * shell on a slow phone connection.
 */
let watchingPreload = false

function recentlyReloaded(): boolean {
  try {
    const at = Number(sessionStorage.getItem(RELOAD_MARK) ?? 0)
    return at > 0 && Date.now() - at < RELOAD_GUARD
  } catch {
    return false
  }
}

function rememberReload(): void {
  try {
    sessionStorage.setItem(RELOAD_MARK, String(Date.now()))
  } catch {
    // Private mode without storage still reloads; it just cannot guard a loop.
  }
}

function isHeld(): boolean {
  return isPageBusy() || !navigator.onLine
}

export function registerServiceWorker(): () => void {
  if (import.meta.env.DEV) return () => undefined
  const listeners: (() => void)[] = []
  let pending = false
  let forced = false
  let applying = false
  let poll: number | null = null
  let checkTimer: number | null = null
  let startTimer: number | null = null
  let started = false
  let registration: ServiceWorkerRegistration | null = null
  let updateSW: ((reload?: boolean) => Promise<void>) | null = null
  let hadController = navigator.serviceWorker?.controller != null
  let controllerChanged = false
  let checking = false
  let lastCheck = Date.now()

  // Panels outside the route boundary import their own chunks: catch those too.
  if (!watchingPreload) {
    watchingPreload = true
    const onPreloadError = (event: Event): void => {
      // No preventDefault: the boundary above the failed panel must still see it.
      const failure = (event as Event & { payload?: unknown }).payload
      if (!navigator.onLine || !isMissingChunk(failure)) return
      // A route/panel boundary paints in the next commit and claims the failure
      // when a reload would cost a draft; give it that moment before deciding.
      window.setTimeout(() => {
        if (recoveryClaimed() || isHeld()) return
        // Only a stale file reloads; packet loss is left to the panel's own retry.
        void recoverMissingChunk(failure)
      }, 500)
    }
    window.addEventListener('vite:preloadError', onPreloadError)
    listeners.push(() => window.removeEventListener('vite:preloadError', onPreloadError))
  }

  const stopPoll = (): void => {
    if (poll === null) return
    window.clearInterval(poll)
    poll = null
  }

  const reloadNow = (): void => {
    applying = true
    pending = false
    stopPoll()
    rememberReload()
    window.location.reload()
  }

  const apply = (force = false): void => {
    if (!pending || applying || !updateSW || !registration) return
    if (isHeld() && !force && !forced) {
      document.documentElement.dataset.update = 'held'
      if (recentlyReloaded()) return
      if (isPageBusy() && !toastActive) {
        toastActive = true
        toast('有新版本，发完这条就换上新版', {
          action: { label: '立即更新', onClick: () => {
            forced = true
            apply(true)
          } },
        })
      }
      return
    }
    // Another tab may have activated the worker before this page resumed.
    if (controllerChanged || !registration.waiting) {
      if (!recentlyReloaded()) {
        document.documentElement.dataset.update = 'reloading'
        reloadNow()
      }
      return
    }
    applying = true
    document.documentElement.dataset.update = 'activating'
    void updateSW(false)
    // Activation can be slower than expected; look again instead of reloading blind.
    window.setTimeout(() => {
      applying = false
      apply()
    }, 3_000)
  }
  let toastActive = false

  const ensurePoll = (): void => {
    if (poll === null) {
      poll = window.setInterval(() => {
        if (!pending) stopPoll()
        else apply()
      }, BUSY_POLL)
    }
  }

  const onControllerChange = (): void => {
    // The first claim is another install of the same shell, not a new build.
    if (!hadController && !pending) {
      hadController = true
      return
    }
    controllerChanged = true
    pending = true
    applying = false
    apply()
    ensurePoll()
  }
  navigator.serviceWorker?.addEventListener('controllerchange', onControllerChange)
  listeners.push(() => navigator.serviceWorker?.removeEventListener('controllerchange', onControllerChange))

  const onNeedRefresh = (): void => {
    document.documentElement.dataset.update = 'waiting'
    pending = true
    toastActive = false
    apply()
    ensurePoll()
  }

  const check = (): void => {
    const now = Date.now()
    if (!navigator.onLine || checking || !registration || now - lastCheck < ONLINE_COOLDOWN) return
    lastCheck = now
    checking = true
    void registration.update().catch(() => undefined).finally(() => {
      checking = false
    })
  }

  const start = (): void => {
    started = true
    startTimer = window.setTimeout(() => {
      if (updateSW) return
      updateSW = registerSW({
        immediate: true,
        onNeedRefresh,
        onRegisteredSW: (_url, next) => {
          if (!next) return
          registration = next
          document.documentElement.dataset.swReady = '1'
          lastCheck = Date.now()
          const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible') check()
          }, CHECK_EVERY)
          checkTimer = timer
          listeners.push(() => window.clearInterval(timer))

          const onVisibility = (): void => {
            if (document.visibilityState === 'visible' && Date.now() - lastCheck > CHECK_AFTER_VISIBLE) check()
          }
          const onOnline = (): void => {
            check()
            apply()
          }
          const onPageShow = (event: PageTransitionEvent): void => {
            if (event.persisted) check()
          }
          document.addEventListener('visibilitychange', onVisibility)
          window.addEventListener('online', onOnline)
          window.addEventListener('pageshow', onPageShow)
          // Sending, finishing dictation or clearing a field can make the page safe.
          const onInput = (): void => apply()
          const onFocusOut = (): void => apply()
          const onDictation = (): void => apply()
          document.addEventListener('input', onInput)
          document.addEventListener('focusout', onFocusOut)
          window.addEventListener('atelier:dictation', onDictation)
          listeners.push(() => {
            document.removeEventListener('visibilitychange', onVisibility)
            window.removeEventListener('online', onOnline)
            window.removeEventListener('pageshow', onPageShow)
            document.removeEventListener('input', onInput)
            document.removeEventListener('focusout', onFocusOut)
            window.removeEventListener('atelier:dictation', onDictation)
          })
        },
      })
    }, 3000)
  }
  const onLoad = (): void => start()
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', onLoad, { once: true })

  return () => {
    if (!started) window.removeEventListener('load', onLoad)
    if (watchingPreload) watchingPreload = false
    pending = false
    stopPoll()
    if (startTimer !== null) window.clearTimeout(startTimer)
    if (checkTimer !== null) window.clearInterval(checkTimer)
    for (const remove of listeners.splice(0)) remove()
  }
}
