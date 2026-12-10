import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { MoreHorizontal } from '@/components/icons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

import type { SideChat } from './model'
import { useDeleteSide, useSideFlag } from './side-actions'

/**
 * The "more" button of one side-chat row and everything it leads to. `open`
 * is owned by the row so a press-and-hold on the row can raise the same menu.
 */
export function SideMenu({
  chat,
  name,
  archived = false,
  open,
  onOpenChange,
  className,
  onDeleted,
  onRename,
}: {
  chat: SideChat
  name: string
  archived?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  className?: string
  onDeleted?: () => void
  onRename?: () => void
}) {
  const flag = useSideFlag()
  const remove = useDeleteSide()
  const [confirming, setConfirming] = useState(false)
  const destroy = (): void => remove.mutate(chat.id, { onSuccess: () => { setConfirming(false); onDeleted?.() } })
  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className={cn('size-8 shrink-0 text-muted-foreground', className)} aria-label="更多">
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!archived && <DropdownMenuItem onSelect={() => flag.mutate({ chat, pinned: !chat.pinned })}>{chat.pinned ? '取消置顶' : '置顶'}</DropdownMenuItem>}
          {onRename && <DropdownMenuItem onSelect={onRename}>重命名</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => flag.mutate({ chat, archived: !archived })}>{archived ? '取消归档' : '归档'}</DropdownMenuItem>
          <DropdownMenuItem className="text-destructive" onSelect={() => { remove.reset(); setConfirming(true) }}>删除</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={(next) => { if (!remove.isPending) setConfirming(next) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除「{name}」？</AlertDialogTitle>
            <AlertDialogDescription>对话和里面的文件会一起删掉，删了不能恢复。</AlertDialogDescription>
          </AlertDialogHeader>
          {remove.isError && <ErrorState compact error={remove.error} onRetry={destroy} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>取消</AlertDialogCancel>
            {/* The dialog stays up until the server answers, so a failure is seen where it was asked for. */}
            <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={(event) => { event.preventDefault(); destroy() }}>
              {remove.isPending ? '删除中…' : '删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
