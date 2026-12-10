import { useCallback, useEffect, useRef, useState } from 'react'

import type { InputSuggestion, SuggestContext, SuggestionProvider } from '../types'

const BACKSPACE_COOLDOWN = 1_500

export interface SuggestionEngineInput {
  providers: readonly SuggestionProvider[]
  base: Omit<SuggestContext, 'text' | 'cursor' | 'isMobile'>
  text: string
  /** Caret when the selection is empty; null while text is selected. */
  cursor: number | null
  isMobile: boolean
  enabled: boolean
  setText(text: string): void
  focus(): void
  onShown?(items: readonly InputSuggestion[]): void
  onAccepted?(item: InputSuggestion): void
}

export interface SuggestionEngine {
  ghost: string | null
  chips: InputSuggestion[]
  composing: boolean
  compositionStart(): void
  compositionEnd(): void
  noteBackspace(): void
  noteCaret(cursor: number | null): void
  dismiss(): void
  accept(): void
  takeChip(item: InputSuggestion): void
  /** True during composition and just after it (Safari sends keys out of order). */
  blocked(): boolean
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    resolve()
  }, { once: true })
  return promise
}

/**
 * Drives the providers for one composer: guards (IME, backspace, caret), the
 * priority waterfall, cancellation, and the small ghost/chip projection.
 * Providers can all fail; the caller keeps typing either way.
 */
export function useInputSuggestions(input: SuggestionEngineInput): SuggestionEngine {
  const [shown, setShown] = useState<{ items: InputSuggestion[]; atText: string } | null>(null)
  const [composing, setComposing] = useState(false)
  const [tick, setTick] = useState(0)

  const textRef = useRef(input.text)
  textRef.current = input.text
  const cursorRef = useRef<number | null>(input.cursor)
  cursorRef.current = input.cursor
  const composingRef = useRef(false)
  const backspaceAt = useRef(0)
  const lastCompositionEnd = useRef(0)
  const dismissedAt = useRef<string | null>(null)
  const requestId = useRef(0)
  const shownProviders = useRef<readonly SuggestionProvider[] | null>(null)
  const controller = useRef<AbortController | null>(null)

  const clear = useCallback(() => {
    requestId.current += 1
    controller.current?.abort()
    controller.current = null
    setShown(null)
  }, [])

  const noteCaret = useCallback((next: number | null) => {
    cursorRef.current = next
  }, [])

  const compositionStart = useCallback(() => {
    composingRef.current = true
    setComposing(true)
    clear()
  }, [clear])

  const compositionEnd = useCallback(() => {
    composingRef.current = false
    lastCompositionEnd.current = Date.now()
    setComposing(false)
    // Safari updates the value a beat after compositionend.
    setTimeout(() => setTick((value) => value + 1), 0)
  }, [])

  const blocked = useCallback(() => composingRef.current || Date.now() - lastCompositionEnd.current < 60, [])

  const noteBackspace = useCallback(() => {
    backspaceAt.current = Date.now()
    clear()
    const timer = setTimeout(() => {
      if (Date.now() - backspaceAt.current >= BACKSPACE_COOLDOWN) setTick((value) => value + 1)
    }, BACKSPACE_COOLDOWN)
    return () => clearTimeout(timer)
  }, [clear])

  const dismiss = useCallback(() => {
    dismissedAt.current = textRef.current
    clear()
  }, [clear])

  const apply = useCallback((item: InputSuggestion) => {
    const current = textRef.current
    input.setText(item.mode === 'suffix' ? current + item.insertText : item.insertText)
    item.onAccept?.()
    input.onAccepted?.(item)
    clear()
    input.focus()
  }, [clear, input])

  const accept = useCallback(() => {
    const item = shown?.items.find((one) => one.mode === 'suffix')
    if (item) apply(item)
  }, [apply, shown])

  useEffect(() => {
    const text = input.text
    const at = input.cursor
    const abort = new AbortController()
    controller.current?.abort()
    controller.current = abort
    const id = requestId.current + 1
    requestId.current = id
    const current = (): boolean => requestId.current === id && !abort.signal.aborted
    const quit = (): void => {
      if (current()) setShown(null)
    }
    if (!input.enabled || composingRef.current || at === null || at !== text.length) return quit()
    // Typing through the ghost keeps the tail; a provider swap or a caret move
    // must re-ask instead of leaving the old text parked in the box.
    const ghost = shown?.items.find((item) => item.mode === 'suffix')
    if (shown && ghost && input.providers === shownProviders.current && text.length > shown.atText.length && text.startsWith(shown.atText)) {
      const typed = text.slice(shown.atText.length)
      if (ghost.insertText.startsWith(typed)) {
        const rest = ghost.insertText.slice(typed.length)
        if (rest === '') setShown(null)
        else setShown({ items: [{ ...ghost, insertText: rest }], atText: text })
        return
      }
    }
    if (dismissedAt.current === text) return quit()
    if (Date.now() - backspaceAt.current < BACKSPACE_COOLDOWN) return
    if (Date.now() - lastCompositionEnd.current < 60) {
      const timer = setTimeout(() => setTick((value) => value + 1), 60)
      return () => clearTimeout(timer)
    }
    const ctx: SuggestContext = { ...input.base, text, cursor: at, isMobile: input.isMobile }
    void (async () => {
      for (const provider of [...input.providers].sort((left, right) => left.priority - right.priority)) {
        if (!provider.canHandle(ctx)) continue
        if (provider.debounceMs > 0) {
          await sleep(provider.debounceMs, abort.signal)
          if (!current()) return
        }
        let items: readonly InputSuggestion[]
        try {
          items = await provider.suggest(ctx, abort.signal)
        } catch (error) {
          // One broken source only loses its own suggestion.
          if (!abort.signal.aborted) console.warn(`suggest: ${provider.id} failed`, error)
          continue
        }
        if (!current()) return
        if (textRef.current !== ctx.text || cursorRef.current !== ctx.cursor) return
        if (items.length === 0) continue
        dismissedAt.current = null
        shownProviders.current = input.providers
        setShown({ items: items.slice(0, 3), atText: ctx.text })
        input.onShown?.(items.slice(0, 3))
        return
      }
      if (current()) setShown(null)
    })()
    // `tick` re-arms after backspace, compositionend and debounce retries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.text, input.cursor, input.enabled, input.isMobile, input.providers, tick])

  // Leaving the composer drops the request; coming back starts fresh.
  useEffect(() => {
    if (!input.enabled) clear()
  }, [input.enabled, clear])

  useEffect(() => {

    return () => {
      requestId.current += 1
      controller.current?.abort()
    }
  }, [])

  const ghost = !input.isMobile ? shown?.items.find((item) => item.mode === 'suffix')?.insertText ?? null : null
  const chips = shown?.items.filter((item) => input.isMobile || item.mode === 'replace') ?? []

  return {
    ghost,
    chips,
    composing,
    compositionStart,
    compositionEnd,
    noteBackspace,
    noteCaret,
    dismiss,
    blocked,
    accept,
    takeChip: apply,
  }
}
