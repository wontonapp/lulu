import { LuluImage } from '@/components/cat-head'
import { cn } from '@/lib/utils'

import { clipLabel } from './clip-label'
import type { MediaClip } from './types'

/**
 * The clips that are actions and can be played: a still (a portrait kept as a
 * clip) is not one, and one still being made or that failed has an address
 * with nothing behind it yet.
 */
export function actionClips(clips: MediaClip[]): MediaClip[] {
  return clips.filter((clip) => clip.kind !== 'image' && clip.url !== '' && clip.pending !== true && clip.failed !== true)
}

/**
 * Every action a work comes with, one tile each; picking one plays it on the
 * stage above.
 */
export function ItemActions({ clips, picked, onPick }: { clips: MediaClip[]; picked: number; onPick: (index: number) => void }) {
  if (clips.length === 0) return <p className="mt-3 rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">还没有动作</p>
  return (
    <ul className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-5" aria-label="动作">
      {clips.map((clip, index) => (
        <li key={`${clip.name}-${index}`} className="min-w-0">
          <button
              type="button"
              aria-pressed={picked === index}
              onClick={() => onPick(index)}
              className={cn('block w-full overflow-hidden rounded-lg border bg-card text-center', picked === index ? 'border-primary ring-2 ring-primary/15' : 'hover:border-foreground/30')}
            >
              <LuluImage src={clip.thumb ?? clip.poster} alt="" className="aspect-square w-full" />
              <span className="block truncate px-1 py-1 text-xs">{clipLabel(clip)}</span>
            </button>
          </li>
      ))}
    </ul>
  )
}
