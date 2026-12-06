import { cn } from '@/lib/utils'

/** First visible character, keeping emoji/ZWJ sequences whole. */
export function firstGrapheme(value: string): string {
  const first = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)[Symbol.iterator]().next().value as { segment: string } | undefined
  return first?.segment ?? value.slice(0, 1)
}

/**
 * Up to four members' pets as whole squares: two sit side by side, three stack
 * one over two, four fill the tile. Nobody is cropped to a strip and no cell
 * stays empty. Without any pet it is the group's first character.
 */
export function GroupMosaic({ images, name, className }: { images: string[]; name: string; className?: string }) {
  const shown = images.slice(0, 4)
  if (shown.length === 0) {
    return <span className={cn('grid shrink-0 place-items-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground', className)}>{firstGrapheme(name)}</span>
  }
  if (shown.length === 1) {
    return <span className={cn('pet-frame shrink-0 overflow-hidden rounded-md bg-muted', className)}><img src={shown[0]} alt="" className="size-full object-cover" /></span>
  }
  return (
    <span className={cn('flex shrink-0 flex-wrap content-center justify-center gap-px overflow-hidden rounded-md bg-accent p-px', className)}>
      {shown.map((image, index) => (
        <span key={`${image}-${index}`} className="aspect-square w-[calc(50%-0.5px)] overflow-hidden rounded-[3px] bg-muted">
          <img src={image} alt="" className="size-full object-cover" loading="lazy" />
        </span>
      ))}
    </span>
  )
}
