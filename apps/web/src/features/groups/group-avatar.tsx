import { LuluImage } from '@/components/cat-head'
import { firstGrapheme, initials } from '@/lib/initials'
import { cn } from '@/lib/utils'

/**
 * Up to four members' pets as whole squares: two sit side by side, three stack
 * one over two, four fill the tile. Nobody is cropped to a strip and no cell
 * stays empty. Without any pet it is the group's first character.
 */
export function GroupMosaic({ images, name, className }: { images: string[]; name: string; className?: string }) {
  const shown = images.slice(0, 4)
  if (shown.length === 0) {
    return <span className={cn('grid shrink-0 place-items-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground', className)}>{firstGrapheme(name.trim()) || '·'}</span>
  }
  if (shown.length === 1) {
    return <span className={cn('pet-frame block shrink-0 overflow-hidden rounded-md bg-muted', className)}><LuluImage src={shown[0]} alt="" className="size-full" /></span>
  }
  return (
    <span className={cn('flex shrink-0 flex-wrap content-center justify-center gap-px overflow-hidden rounded-md bg-accent p-px', className)}>
      {shown.map((image, index) => (
        <span key={`${image}-${index}`} className="aspect-square w-[calc(50%-0.5px)] overflow-hidden rounded-[3px] bg-muted">
          <LuluImage src={image} alt="" className="size-full" />
        </span>
      ))}
    </span>
  )
}

const TONES = ['--icon-chat', '--icon-lulu', '--icon-work', '--icon-money', '--icon-people', '--icon-time'] as const

/** A person, not a pet: their initials on a colour that follows the user id, so two people never swap colours when a name changes. */
export function PersonAvatar({ name, userId, max = 2, className }: { name: string; userId?: string; max?: number; className?: string }) {
  let hash = 0
  for (const char of userId ?? name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  const tone = TONES[hash % TONES.length]!
  const text = initials(name, max)
  return (
    <span
      role="img"
      aria-label={name}
      className={cn('grid shrink-0 place-items-center overflow-hidden rounded-full font-medium leading-none tracking-tight', text.length > 1 ? 'text-[10px]' : 'text-[11px]', className)}
      style={{ background: `color-mix(in oklch, var(${tone}) 18%, var(--card))`, color: `var(${tone})` }}
    >
      {text || '·'}
    </span>
  )
}
