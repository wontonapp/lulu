import { useSyncExternalStore } from 'react'

export interface Screen {
  /** The on-screen keyboard is up. */
  keyboard: boolean
  /** The part of the screen that can be seen, when the page's own height does not match it; unset while they agree. */
  height: number | undefined
  /** Where Safari slid that part to under the keyboard. */
  top: number
}

const REST: Screen = { keyboard: false, height: undefined, top: 0 }

/** The shell root that follows the screen; pages mark their fixed height with `h-dvh` inside it. */
export const SCREEN_ROOT = { 'data-screen': '' }

let state = REST
let stop: (() => void) | null = null
const listeners = new Set<() => void>()

function editing(): boolean {
  const node = document.activeElement
  return node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement || (node instanceof HTMLElement && node.isContentEditable)
}

/**
 * A soft keyboard can come up here. Touch points alone do not say so: a
 * laptop with a touchscreen has them and is driven by a mouse, and its window
 * getting shorter is a resize, not a keyboard.
 */
export function isTouch(): boolean {
  if (window.matchMedia('(pointer: coarse)').matches) return true
  return navigator.maxTouchPoints > 0 && !window.matchMedia('(pointer: fine)').matches
}

function show(next: Screen): void {
  if (next.keyboard === state.keyboard && next.height === state.height && next.top === state.top) return
  const root = document.documentElement
  if (next.height === undefined) {
    root.removeAttribute('data-screen-pinned')
    root.style.removeProperty('--screen-h')
    root.style.removeProperty('--screen-top')
  } else {
    // The attribute restyles the whole shell, so it is only touched when the pin starts.
    if (state.height === undefined) root.setAttribute('data-screen-pinned', '')
    if (next.height !== state.height) root.style.setProperty('--screen-h', `${next.height}px`)
    if (next.top !== state.top || state.height === undefined) root.style.setProperty('--screen-top', `${next.top}px`)
  }
  state = next
  for (const notify of listeners) notify()
}

/**
 * The one watcher of the visible screen on touch devices. iOS keeps `100dvh`
 * (and sometimes `innerHeight`) at full height under the keyboard, after it
 * closes, and after a return from the background, and slides the page
 * instead; only `visualViewport` says what can be seen. Whenever the two
 * disagree the shell is pinned to the visible part, so the input and the tab
 * bar cannot end up below the screen whatever caused the disagreement.
 */
function watch(): () => void {
  const vv = window.visualViewport
  if (!vv || !isTouch()) return () => undefined
  // `100dvh` as the layout sees it, which is what the shell would be without a pin.
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100dvh;visibility:hidden;pointer-events:none'
  document.body.append(probe)
  const layout = (): number => Math.max(window.innerHeight, probe.offsetHeight)
  // The height with the keyboard down. Android shrinks the layout with the
  // keyboard, so while something is being typed in only growth is believed.
  let page = layout()
  let full = page
  let width = window.innerWidth
  let frame = 0
  let rest = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Sliding under the keyboard fires on every frame and changes no height, so it reuses the last measure instead of forcing a layout. */
  const place = (): void => {
    const zoomed = (vv.scale ?? 1) > 1.05
    const hidden = full - vv.height
    const keyboard = !zoomed && (hidden > 120 || (editing() && hidden > 36))
    const off = !zoomed && (page - vv.height > 1 || (keyboard && (vv.offsetTop ?? 0) > 0.5))
    if (state.keyboard && !keyboard) home()
    // Without the keyboard nothing is meant to be slid: an offset left over
    // then is Safari's, and following it would push the bottom off the screen.
    show({ keyboard, height: off ? vv.height : undefined, top: off && keyboard ? (vv.offsetTop ?? 0) : 0 })
  }
  const sync = (): void => {
    page = layout()
    if (window.innerWidth !== width) {
      width = window.innerWidth
      full = page
    } else if (!editing() || page > full) full = page
    place()
  }
  /** Safari slides the page to show an input and does not always slide it back. */
  const home = (): void => {
    cancelAnimationFrame(rest)
    rest = requestAnimationFrame(() => {
      const zoomed = (vv.scale ?? 1) > 1.05
      const fixed = document.querySelector('[data-screen] .h-dvh') !== null
      if (!zoomed && fixed && !state.keyboard && (window.scrollY !== 0 || (vv.offsetTop ?? 0) !== 0)) window.scrollTo(0, 0)
      sync()
    })
  }
  const soon = (): void => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(sync)
  }
  const back = (): void => {
    if (document.visibilityState !== 'visible') return
    sync()
    home()
  }
  const onFocus = (): void => {
    // The new focus is not set yet when focusout fires.
    clearTimeout(timer)
    timer = setTimeout(sync, 120)
  }

  sync()
  vv.addEventListener('resize', sync)
  vv.addEventListener('scroll', place)
  window.addEventListener('resize', soon)
  window.addEventListener('orientationchange', soon)
  window.addEventListener('pageshow', back)
  document.addEventListener('visibilitychange', back)
  document.addEventListener('focusin', onFocus)
  document.addEventListener('focusout', onFocus)
  return () => {
    cancelAnimationFrame(frame)
    cancelAnimationFrame(rest)
    clearTimeout(timer)
    vv.removeEventListener('resize', sync)
    vv.removeEventListener('scroll', place)
    window.removeEventListener('resize', soon)
    window.removeEventListener('orientationchange', soon)
    window.removeEventListener('pageshow', back)
    document.removeEventListener('visibilitychange', back)
    document.removeEventListener('focusin', onFocus)
    document.removeEventListener('focusout', onFocus)
    probe.remove()
    show(REST)
  }
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  stop ??= watch()
  return () => {
    listeners.delete(notify)
    if (listeners.size > 0) return
    stop?.()
    stop = null
  }
}

export function useScreen(): Screen {
  return useSyncExternalStore(subscribe, () => state, () => REST)
}

/** The on-screen keyboard is up: the tab bar steps aside and docks drop their bottom padding. */
export function useKeyboard(): boolean {
  return useScreen().keyboard
}
