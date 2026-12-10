import type { FollowUpItem } from './store'

/** Under the newest reply; a tap copies the question into the composer. */
export function FollowUpChips({ items, onPick }: { items: FollowUpItem[]; onPick: (prompt: string) => void }) {
  if (items.length === 0) return null
  return (
    <div className="scroll-hint-x mt-2 flex gap-1.5 pb-0.5">
      {items.map((item) => (
        <button
          key={item.prompt}
          type="button"
          className="max-w-56 shrink-0 truncate rounded-full border border-dashed border-border bg-card min-h-9 px-3 py-2 text-xs md:min-h-7 md:py-1 whitespace-nowrap text-foreground/80 transition-colors hover:border-solid"
          title={item.label}
          onClick={() => onPick(item.prompt)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
