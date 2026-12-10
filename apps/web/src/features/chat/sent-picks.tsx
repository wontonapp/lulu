import { MousePointerClick } from '@/components/icons'

import { pickLabel, type PreviewPick } from '@/lib/pick'

/** The page elements a sent line pointed at, above its bubble. */
export function SentPicks({ picks }: { picks: PreviewPick[] }) {
  if (picks.length === 0) return null
  return (
    <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
      {picks.map((pick, index) => (
        <span key={`${pick.selector}-${index}`} className="inline-flex max-w-full items-center gap-1 rounded-md border border-info/30 bg-info/8 px-2 py-0.5 text-[11px] text-info">
          <MousePointerClick className="size-3 shrink-0" />
          <span className="truncate">{pickLabel(pick)}</span>
        </span>
      ))}
    </div>
  )
}
