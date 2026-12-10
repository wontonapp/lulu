export type SuggestSource = 'history' | 'followup' | 'autocomplete'

export interface SuggestContext {
  chatId: string | null
  chatKind: 'main' | 'side' | 'task' | 'group' | 'dm'
  projectId: string | null
  /** Current composer text and caret (read only). */
  text: string
  cursor: number
  /** The previous line the user sent in this chat; null in a fresh one. */
  lastUserMessage?: string
  isMobile: boolean
}

export interface InputSuggestion {
  id: string
  source: SuggestSource
  /** `suffix` continues the text; `replace` swaps the whole box. */
  mode: 'suffix' | 'replace'
  /** What lands in the box when taken. */
  insertText: string
  /** Short caption for a mobile chip. */
  chipLabel: string
  confidence: number
  onAccept?: () => void
}

/**
 * One suggestion source. The composer knows only this shape; history,
 * follow-ups and model completion plug in without touching it.
 */
export interface SuggestionProvider {
  readonly id: SuggestSource
  /** Lower runs first. */
  readonly priority: number
  /** Waiting time before an asynchronous provider is asked. */
  readonly debounceMs: number
  canHandle(ctx: SuggestContext): boolean
  suggest(ctx: SuggestContext, signal: AbortSignal): Promise<readonly InputSuggestion[]> | readonly InputSuggestion[]
}
