import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { AttachmentChip } from './attachment-chip'
import { BubbleStamp, type Delivery } from './bubble'

export const IMAGE_PATH = /\.(png|jpe?g|gif|webp|avif|heic|heif)$/i

export const isImagePath = (path: string): boolean => IMAGE_PATH.test(path)

export const isImageOnly = (text: string, attachments: readonly string[]): boolean =>
  text.trim() === '' && attachments.length > 0 && attachments.every(isImagePath)

/** Pictures stand alone: no empty bubble, no file name, one stamp on the last frame. */
export function ImageMessage({ taskId, paths, at, delivery, className, children }: {
  taskId: string | null
  paths: string[]
  at?: string | null
  delivery?: Delivery
  className?: string
  children?: ReactNode
}) {
  const many = paths.length > 1
  return (
    <div className={cn('grid max-w-full gap-1.5', many ? 'w-full max-w-md grid-cols-2' : 'w-fit', className)} data-image-message>
      {paths.map((path, index) => (
        <AttachmentChip
          key={`${path}-${index}`}
          taskId={taskId}
          path={path}
          bare
          square={many}
          overlay={index === paths.length - 1 ? <BubbleStamp at={at} delivery={delivery} variant="overlay" /> : undefined}
        />
      ))}
      {children}
    </div>
  )
}
