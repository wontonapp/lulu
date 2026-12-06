import { Plus } from '@/components/icons'

import { Cover } from './media'
import type { MediaClip, Pet } from './types'

/** Selected pet plus the potion's own effect clip, with a plus between. */
export function DrinkStage({
  pets,
  petId,
  onPet,
  effectName,
  effectPortrait,
  effectClip,
}: {
  pets: Pet[]
  petId: string
  onPet: (petId: string) => void
  effectName: string
  effectPortrait?: string | null
  effectClip?: MediaClip
}) {
  const pet = pets.find((one) => one.id === petId)
  return (
    <div className="space-y-2">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
        <div className="min-w-0">
          <Cover
            clip={pet?.clips.find((clip) => clip.name.startsWith('idle')) ?? pet?.clips[0]}
            portrait={pet?.portraitSmall ?? pet?.portrait}
            alt={pet?.name ?? '选中的噜噜'}
            active={Boolean(pet)}
          />
          <p className="mt-1 truncate text-center text-xs text-muted-foreground">{pet?.name ?? '先选一只'}</p>
        </div>
        <Plus className="size-5 text-muted-foreground" />
        <div className="min-w-0">
          <Cover clip={effectClip} portrait={effectPortrait} alt={effectName} active />
          <p className="mt-1 truncate text-center text-xs text-muted-foreground">{effectName}</p>
        </div>
      </div>
      {pets.length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {pets.map((one) => (
            <div
              key={one.id}
              role="button"
              tabIndex={0}
              onClick={() => onPet(one.id)}
              onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && onPet(one.id)}
              className="w-16 shrink-0 cursor-pointer"
              aria-label={one.name}
            >
              <Cover
                clip={one.clips.find((clip) => clip.name.startsWith('idle')) ?? one.clips[0]}
                portrait={one.portraitSmall ?? one.portrait}
                alt={one.name}
                active={one.id === petId}
                className={one.id === petId ? 'outline-2 outline-offset-2 outline-foreground' : ''}
              />
              <span className="mt-0.5 block truncate text-center text-[11px]">{one.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
