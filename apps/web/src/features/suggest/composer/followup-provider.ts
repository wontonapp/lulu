import type { FollowUpItem } from '../followup/store'
import type { SuggestionProvider } from '../types'

/**
 * The first question of the last reply, shown in an empty desktop box. On a
 * phone the reply's own chips already carry all three, so it stays silent.
 */
export function followUpProvider(items: () => FollowUpItem[] | null): SuggestionProvider {
  return {
    id: 'followup',
    priority: 10,
    debounceMs: 0,
    canHandle: (ctx) => !ctx.isMobile && ctx.text === '',
    suggest: () => {
      const first = items()?.[0]
      if (!first) return []
      return [{
        id: 'followup:first',
        source: 'followup',
        mode: 'suffix',
        insertText: first.prompt,
        chipLabel: first.label,
        confidence: 1,
      }]
    },
  }
}
