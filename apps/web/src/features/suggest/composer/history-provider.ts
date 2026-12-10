import type { SuggestionProvider } from '../types'
import { searchHistory } from './history-store'

/** Free, local, and instant: it only reads what the user already sent. */
export function historyProvider(userId: string): SuggestionProvider {
  return {
    id: 'history',
    priority: 20,
    debounceMs: 0,
    canHandle: (ctx) => ctx.text.trim().length >= 2 && ctx.cursor === ctx.text.length,
    suggest: (ctx) => searchHistory(userId, ctx),
  }
}
