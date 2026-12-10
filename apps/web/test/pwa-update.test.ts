// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { toast, update } = vi.hoisted(() => ({ toast: vi.fn(), update: vi.fn(async (_reload?: boolean) => undefined) }))
type Options = { onNeedRefresh?: () => void; onRegisteredSW?: (url: string, registration: unknown) => void }
let options: Options = {}
vi.mock('sonner', () => ({ toast }))
vi.mock('virtual:pwa-register', () => ({
  registerSW: (next: Options) => {
    options = next
    return async (reload?: boolean): Promise<void> => {
      await update(reload)
    }
  },
}))

import { registerServiceWorker } from '../src/pwa'

const flush = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}

const listeners = new Map<string, Set<() => void>>()
const registration = { waiting: null as object | null, update: vi.fn(async (_reload?: boolean) => undefined) }
const reload = vi.fn()
const descriptor = Object.getOwnPropertyDescriptor(window, 'location')
const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')
let cleanup = (): void => undefined

function fire(type: string): void {
  for (const listener of listeners.get(type) ?? []) listener()
}

function draftSignal(): void {
  document.dispatchEvent(new Event('input', { bubbles: true }))
}

async function boot(): Promise<void> {
  cleanup = registerServiceWorker()
  window.dispatchEvent(new Event('load'))
  await flush(3_000)
  options.onRegisteredSW?.('/sw.js', registration)
}

describe('applying a new build', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubEnv('DEV', false)
    document.body.innerHTML = ''
    delete document.documentElement.dataset.dictating
    delete document.documentElement.dataset.sending
    sessionStorage.clear()
    listeners.clear()
    registration.waiting = null
    registration.update.mockClear()
    update.mockClear()
    toast.mockClear()
    reload.mockClear()
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        addEventListener: (type: string, listener: () => void) => {
          const set = listeners.get(type) ?? new Set()
          set.add(listener)
          listeners.set(type, set)
        },
        removeEventListener: (type: string, listener: () => void) => listeners.get(type)?.delete(listener),
      },
    })
    await boot()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
    if (descriptor) Object.defineProperty(window, 'location', descriptor)
    if (online) Object.defineProperty(Navigator.prototype, 'onLine', online)
  })

  it('activates a waiting worker and reloads exactly once', async () => {
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(update).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()
    registration.waiting = null
    fire('controllerchange')
    expect(reload).toHaveBeenCalledTimes(1)
    await flush(5_000)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('ignores the first claim of an uncontrolled page, then still updates', async () => {
    cleanup()
    listeners.clear()
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: null,
        addEventListener: (type: string, listener: () => void) => {
          const set = listeners.get(type) ?? new Set()
          set.add(listener)
          listeners.set(type, set)
        },
        removeEventListener: (type: string, listener: () => void) => listeners.get(type)?.delete(listener),
      },
    })
    await boot()
    fire('controllerchange')
    expect(reload).not.toHaveBeenCalled()
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(update).toHaveBeenCalledWith(false)
    expect(reload).not.toHaveBeenCalled()
    registration.waiting = null
    fire('controllerchange')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('updates when another tab activates while a draft is open', () => {
    const draft = document.createElement('textarea')
    draft.value = '草稿'
    document.body.append(draft)
    draft.focus()
    fire('controllerchange')
    expect(reload).not.toHaveBeenCalled()
    draft.value = ''
    draftSignal()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads at once when another tab already activated the worker', () => {
    fire('controllerchange')
    options.onNeedRefresh?.()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a draft in another field, then reloads once it is cleared', async () => {
    const draft = document.createElement('textarea')
    draft.value = '写了一半'
    const empty = document.createElement('input')
    document.body.append(draft, empty)
    empty.focus()
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(reload).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledTimes(1)

    registration.waiting = null
    fire('controllerchange')
    expect(reload).not.toHaveBeenCalled()
    draft.value = ''
    draft.dispatchEvent(new Event('input', { bubbles: true }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads on the toast action even with a draft', () => {
    const draft = document.createElement('textarea')
    draft.value = '草稿'
    document.body.append(draft)
    draft.focus()
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(update).not.toHaveBeenCalled()
    const action = (toast.mock.calls[0]?.[1] as { action: { onClick: () => void } }).action
    action.onClick()
    expect(update).toHaveBeenCalledWith(false)
    registration.waiting = null
    fire('controllerchange')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('waits for an in-flight send', () => {
    document.documentElement.dataset.sending = 'true'
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(reload).not.toHaveBeenCalled()
    registration.waiting = null
    fire('controllerchange')
    expect(reload).not.toHaveBeenCalled()
    document.documentElement.dataset.sending = ''
    draftSignal()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not hold on a dictation error, only while recording', () => {
    document.documentElement.dataset.dictating = 'recording'
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(update).not.toHaveBeenCalled()
    document.documentElement.dataset.dictating = 'error'
    window.dispatchEvent(new Event('atelier:dictation'))
    expect(update).toHaveBeenCalledWith(false)
    registration.waiting = null
    fire('controllerchange')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a waiting worker offline and applies once back online', () => {
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => false })
    registration.waiting = {}
    options.onNeedRefresh?.()
    expect(update).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => true })
    window.dispatchEvent(new Event('online'))
    expect(update).toHaveBeenCalledWith(false)
    registration.waiting = null
    fire('controllerchange')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('rechecks the draft after the activation fallback', async () => {
    registration.waiting = {}
    options.onNeedRefresh?.()
    const draft = document.createElement('textarea')
    draft.value = '又写了'
    document.body.append(draft)
    draft.focus()
    registration.waiting = null
    fire('controllerchange')
    await flush(4_000)
    expect(reload).not.toHaveBeenCalled()
    draft.value = ''
    draft.dispatchEvent(new Event('input', { bubbles: true }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('waits out the reload guard instead of looping', async () => {
    sessionStorage.setItem('atelier.sw-reload', String(Date.now()))
    registration.waiting = {}
    options.onNeedRefresh?.()
    registration.waiting = null
    fire('controllerchange')
    expect(reload).not.toHaveBeenCalled()
    await flush(61_000)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
