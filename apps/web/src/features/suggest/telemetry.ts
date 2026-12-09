import { api } from '@/lib/api'
import type { SuggestSource } from './types'

/** Counts only, never the text; a failed call is not worth a toast. */
export function trackSuggestion(source: SuggestSource, kind: 'shown' | 'accepted', surface: 'desktop' | 'mobile'): void {
  void api('/api/suggest/telemetry', { method: 'POST', body: { source, kind, surface } }).catch(() => undefined)
}
