import type { CSSProperties } from 'react'

import { cn } from '@/lib/utils'

import { displayTone } from './capsule/tone'
import { Cover } from './media'
import type { Machine, MachineEntry } from './data'

const TIER_ORDER = { common: 0, rare: 1, hidden: 2 } as const
const POTION_TONE: Record<string, string> = {
  nod: '--icon-chat', shake: '--icon-lulu', spin: '--icon-people', startle: '--icon-danger',
  sway: '--icon-work', sparkle: '--icon-money', squash: '--icon-system', stretch: '--icon-time',
}
const POTION_GLYPH: Record<string, string> = {
  nod: '↓', shake: '↔', spin: '↻', startle: '!', sway: '~', sparkle: '✦', squash: '⤓', stretch: '⤒',
}
const POTION_BY_NAME: Record<string, string> = {
  点头: 'nod', 摇头: 'shake', 转圈: 'spin', 吓一跳: 'startle', 摇摆舞: 'sway', 星星闪光: 'sparkle', 压扁回弹: 'squash', 伸懒腰: 'stretch',
}
const POTION_TONES = Object.values(POTION_TONE)

function potionKey(id: string, name: string): string {
  if (id !== '') return POTION_BY_NAME[id] ?? id
  return POTION_BY_NAME[name] ?? name
}

function potionTone(key: string): string {
  const known = POTION_TONE[key]
  if (known) return known
  let hash = 0
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return POTION_TONES[hash % POTION_TONES.length]!
}

/** One potion bottle per effect: the five shipped portraits are the same picture. */
export function PotionArt({ id = '', name = '', className }: { id?: string; name?: string; className?: string }) {
  const key = potionKey(id, name)
  return (
    <svg viewBox="0 0 40 40" className={cn('size-full', className)} style={{ color: `var(${potionTone(key)})` }} aria-hidden>
      <rect x="14" y="4" width="12" height="5" rx="2" fill="currentColor" opacity="0.6" />
      <path d="M16 9h8v3.2c4 1.8 6.5 5.4 6.5 9.8 0 6.7-4.7 11.5-10.5 11.5S9.5 28.7 9.5 22c0-4.4 2.5-8 6.5-9.8Z" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10.2 23.4h19.6c-.3 5.6-4.6 9.8-9.8 9.8s-9.5-4.2-9.8-9.8Z" fill="currentColor" fillOpacity="0.72" />
      <text x="20" y="30" textAnchor="middle" fontSize="11" fontWeight="600" fill="white" stroke="currentColor" strokeWidth="0.6" paintOrder="stroke">{POTION_GLYPH[key] ?? (name.slice(0, 1) || '·')}</text>
    </svg>
  )
}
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
        <div className={cn('size-full bg-[color-mix(in_srgb,var(--tone)_10%,var(--card))] p-0.5', !entry.owned && 'opacity-90')}>
          <PotionArt id={entry.id} name={entry.name} />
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
      {full ? (
        <div className="relative m-2 overflow-hidden rounded-t-[2.5rem] rounded-b-xl border-2 border-[color-mix(in_srgb,var(--tone)_45%,var(--border))] bg-[linear-gradient(to_bottom,color-mix(in_srgb,var(--tone)_20%,var(--card)),color-mix(in_srgb,var(--tone)_6%,var(--card)))] px-2 pt-7 pb-2">
          <span aria-hidden className="pointer-events-none absolute inset-x-5 top-1.5 h-2 rounded-full bg-white/45 blur-[1px] dark:bg-white/12" />
          <div className="scrollbar-thin relative grid max-h-[38dvh] grid-cols-6 gap-1.5 overflow-y-auto overscroll-contain rounded-lg bg-background/60 p-2 md:max-h-[42dvh]">
            {shown.map((entry) => <GachaSlot key={entry.id} entry={entry} fluid potion={machine.kind === 'transform'} />)}
          </div>
        </div>
      ) : (
        <div className="relative m-2 overflow-hidden rounded-t-[2.5rem] rounded-b-xl border-2 border-[color-mix(in_srgb,var(--tone)_45%,var(--border))] bg-[linear-gradient(to_bottom,color-mix(in_srgb,var(--tone)_20%,var(--card)),color-mix(in_srgb,var(--tone)_6%,var(--card)))] px-2 pt-6 pb-2">
          <span aria-hidden className="pointer-events-none absolute inset-x-5 top-1.5 h-2 rounded-full bg-white/45 blur-[1px] dark:bg-white/12" />
          <div className="relative flex gap-1.5 overflow-hidden">
            {shown.map((entry) => <GachaSlot key={entry.id} entry={entry} potion={machine.kind === 'transform'} />)}
            {rest > 0 && <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-[11px] text-muted-foreground">+{rest}</span>}
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
        {full && onOpen ? (
          <button type="button" className="rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={onOpen} aria-label="扭一次">
            {knob}
          </button>
        ) : (
          knob
        )}
        <div className="ml-auto text-right">
          <p className="text-xs font-medium">{machine.price} 点数</p>
          <p className="text-[11px] text-muted-foreground tabular-nums">{machine.total > 0 ? `已有 ${entries.filter((entry) => entry.owned).length}/${machine.total}` : '还没上款'}</p>
        </div>
      </div>
    </div>
  )
}

/** What the machine holds, for pages where the machine itself is drawn elsewhere. */
export function GachaReel({ machine, hideProgress = false }: { machine: Machine; hideProgress?: boolean }) {
  const entries = [...machine.entries].sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier])
  return (
    <div
      className="w-full min-w-0 overflow-hidden rounded-2xl border bg-card p-2 shadow-sm"
      style={{ '--tone': displayTone(machine.color) } as CSSProperties}
    >
      <div className="scrollbar-thin grid max-h-[38dvh] grid-cols-6 gap-1.5 overflow-y-auto overscroll-contain md:max-h-[42dvh]">
        {entries.map((entry) => <GachaSlot key={entry.id} entry={entry} fluid potion={machine.kind === 'transform'} />)}
      </div>
      {!hideProgress && <p className="px-1 pt-2 text-right text-[11px] text-muted-foreground tabular-nums">{machine.total > 0 ? `已有 ${entries.filter((entry) => entry.owned).length}/${machine.total}` : '还没上款'}</p>}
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
