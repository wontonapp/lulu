import type { InputSuggestion } from './types'

/** One row above the box on a phone; a tap fills, it never sends. */
export function SuggestionBar({ items, onPick }: { items: InputSuggestion[]; onPick: (item: InputSuggestion) => void }) {
  if (items.length === 0) return null
  return (
    <div className="scroll-hint-x flex gap-1.5 pb-1.5" aria-label="输入提示">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          title={item.chipLabel}
          className="h-8 max-w-56 shrink-0 truncate rounded-full border bg-card px-3 text-xs text-muted-foreground"
          onMouseDown={(event) => {
            // Keep focus (and the phone keyboard) while a sideways swipe scrolls.
            event.preventDefault()
          }}
          onClick={() => onPick(item)}
        >
          {item.chipLabel}
        </button>
      ))}
    </div>
  )
}
