import type { CSSProperties } from 'react'

import { Flask } from '@/components/icons'
import { cn } from '@/lib/utils'

import { Cover } from './media'
import type { Machine, MachineEntry } from './data'

const TIER_ORDER = { common: 0, rare: 1, hidden: 2 } as const
const TIER_RING = { common: 'ring-border', rare: 'ring-info/50', hidden: 'ring-warn/70' } as const

/** Slot for one reel entry: the art, a plain silhouette while material is missing, or ？ for hidden. */
export function GachaSlot({ entry, fluid = false, potion = false }: { entry: MachineEntry; fluid?: boolean; potion?: boolean }) {
  return (
    <div
      className={cn(
        'relative min-w-0 shrink-0 overflow-hidden rounded-md bg-muted ring-1 ring-inset',
        TIER_RING[entry.tier],
        fluid ? 'aspect-square w-full' : 'size-10',
      )}
      title={entry.tier === 'hidden' ? '隐藏款' : entry.name}
    >
      {entry.tier === 'hidden' ? (
        <span className="grid size-full place-items-center text-base font-semibold text-warn">？</span>
      ) : potion ? (
        <div className="flex size-full flex-col items-center justify-center gap-0.5 bg-[color-mix(in_srgb,var(--tone)_12%,var(--card))] p-0.5">
          <Flask className="size-5 shrink-0" aria-hidden />
          <span className="w-full truncate text-center text-[9px] leading-none">{entry.name}</span>
        </div>
      ) : entry.portrait ? (
        <div className={entry.owned ? 'size-full' : 'size-full opacity-80 grayscale-[.35] dark:opacity-60'}>
          <Cover clip={undefined} portrait={entry.portrait} alt={entry.owned ? entry.name : '还没开到'} className="size-full rounded-none after:hidden" noToggle />
        </div>
      ) : (
        <div className={cn('size-full p-1.5', entry.owned ? 'text-foreground/60' : 'text-foreground/25')}>
          <svg viewBox="0 0 24 24" className="size-full fill-current" aria-hidden>
            <path d="M4.5 9.5 3.2 4.2l4.6 2.4a8.4 8.4 0 0 1 8.4 0l4.6-2.4-1.3 5.3a8.4 8.4 0 1 1-15 0Z" />
          </svg>
        </div>
      )}
    </div>
  )
}

/** The cabinet itself: dome, reels, knob and tray. The colour is the machine's theme. */
export function GachaCabinet({ machine, full = false, onOpen }: { machine: Machine; full?: boolean; onOpen?: () => void }) {
  const entries = [...machine.entries].sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier])
  // Cards keep the hidden slot on screen instead of letting a long reel push it off.
  const shown = full ? entries : [...entries.filter((entry) => entry.tier !== 'hidden').slice(0, 5), ...entries.filter((entry) => entry.tier === 'hidden')]
  const rest = entries.length - shown.length
  const knob = (
    <span
      className={cn(
        'relative grid size-11 place-items-center rounded-full border-2 border-[var(--tone)] bg-[color-mix(in_srgb,var(--tone)_22%,var(--card))] shadow-inner',
        onOpen && 'transition-transform active:rotate-45',
      )}
      aria-hidden={onOpen ? undefined : true}
    >
      <span className="h-4 w-0.5 rounded-full bg-[var(--tone)]" />
    </span>
  )
  return (
    <div
      className="w-full min-w-0 overflow-hidden rounded-2xl border-2 bg-card shadow-sm"
      style={{ '--tone': machine.color, borderColor: 'var(--tone)' } as CSSProperties}
    >
      <div className="border-b-2 bg-[color-mix(in_srgb,var(--tone)_18%,var(--card))] px-3 pt-2.5 pb-2">
        <div className="mx-auto h-6 w-16 rounded-t-full border-2 border-b-0 border-[color-mix(in_srgb,var(--tone)_55%,var(--border))] bg-background/50" />
      </div>
      <div className="p-2">
        {full ? (
          <div className="grid grid-cols-6 gap-1.5 rounded-lg bg-background/60 p-2">
            {shown.map((entry) => <GachaSlot key={entry.id} entry={entry} fluid potion={machine.kind === 'transform'} />)}
          </div>
        ) : (
          <div className="flex gap-1.5 overflow-hidden rounded-lg bg-background/60 p-1.5">
            {shown.map((entry) => <GachaSlot key={entry.id} entry={entry} potion={machine.kind === 'transform'} />)}
            {rest > 0 && <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-[11px] text-muted-foreground">+{rest}</span>}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
        {full && onOpen ? (
          <button type="button" className="rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={onOpen} aria-label="扭一次">
            {knob}
          </button>
        ) : (
          knob
        )}
        <div className="ml-auto text-right">
          <p className="text-xs font-medium">{machine.price} 点</p>
          <p className="text-[11px] text-muted-foreground tabular-nums">{machine.total > 0 ? `已有 ${entries.filter((entry) => entry.owned).length}/${machine.total}` : '还没上款'}</p>
        </div>
      </div>
    </div>
  )
}

/** Capsule drop and split; the result card fades in behind the halves. */
export function GachaStage({ done = false }: { done?: boolean }) {
  return (
    <div className={`gacha-stage pointer-events-none relative mx-auto h-32 w-full${done ? ' gacha-stage-done' : ''}`}>
      <div className="gacha-knob absolute top-2 left-1/2 size-10 -translate-x-1/2 rounded-full border-2 border-[var(--tone,var(--border))] bg-background/80">
        <span className="absolute top-1 left-1/2 h-3 w-0.5 -translate-x-1/2 rounded-full bg-foreground/40" />
      </div>
      <div className="gacha-capsule absolute bottom-3 left-1/2 size-16 -translate-x-1/2">
        <span className="gacha-cap-top absolute inset-x-0 top-0 h-8 rounded-t-full border-2 border-b-0 border-warn/70 bg-warn/25" />
        <span className="gacha-cap-bottom absolute inset-x-0 bottom-0 h-8 rounded-b-full border-2 border-t-0 border-warn/70 bg-warn/40" />
      </div>
      <div className="absolute inset-x-0 bottom-0 mx-auto h-2 w-28 rounded-full bg-border/70" />
    </div>
  )
}
