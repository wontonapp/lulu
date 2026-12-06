import { Ban, MessageCircle, MoreHorizontal, Star, Trash, UserPlus } from '@/components/icons'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { AgentAvatar } from '@/features/agents/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { FriendCard } from '@cellar/shared'

import { useBlockUser, useFriendRequest, useOpenDm, useRemoveFriend, useUnblockUser } from './data'

/** The public card, also used from search results before friendship exists. */
export function CardDialog({ card, status, starred, open, onOpenChange }: { card: FriendCard | null; status: string | null; starred: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const request = useFriendRequest()
  const openDm = useOpenDm()
  const block = useBlockUser()
  const unblock = useUnblockUser()
  const remove = useRemoveFriend()
  if (!card) return null

  const message = async (): Promise<void> => {
    try {
      const created = await openDm.mutateAsync(card.userId)
      onOpenChange(false)
      navigate(`/dm/${created.taskId}`)
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : '打不开私聊')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        {(status === 'accepted' || status === null) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="absolute top-3 right-10 size-7 text-muted-foreground" aria-label="更多">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {status === 'accepted' && (
                <DropdownMenuItem onSelect={() => remove.mutate(card.userId, { onSuccess: () => { toast.success('已删好友'); onOpenChange(false) } })}>
                  <Trash /> 删好友
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => void block.mutateAsync(card.userId).then(() => { toast.success('已拉黑'); onOpenChange(false) })}>
                <Ban /> 拉黑
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="flex flex-col items-center gap-2 pt-2 text-center">
          <AgentAvatar src={card.image} name={card.name} className="size-16" />
          <DialogTitle>{card.name}</DialogTitle>
          <p className="-mt-1 text-xs text-muted-foreground">@{card.username}</p>
          <p className="text-sm">{card.description}</p>
          <div className="flex flex-wrap justify-center gap-1.5 pt-1">
            {card.skills.map((skill) => (
              <span key={skill.id} className="rounded bg-muted px-1.5 py-[3px] text-[11px] leading-none text-muted-foreground" title={skill.description}>
                {skill.name}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          {status === 'accepted' && (
            <Button size="sm" className="gap-1.5" onClick={() => void message()} disabled={openDm.isPending}>
              <MessageCircle /> 发私聊
            </Button>
          )}
          {status === null && (
            <>
              <Button size="sm" className="gap-1.5" onClick={() => request.mutate(card.userId, { onSuccess: () => toast.success('请求已发出，等对方同意') })} disabled={request.isPending}>
                <UserPlus /> 加好友
              </Button>
            </>
          )}
          {status === 'pending_out' && <span className="text-sm text-muted-foreground">已发请求，等对方同意</span>}
          {status === 'pending_in' && (
            <Button size="sm" onClick={() => request.mutate(card.userId, { onSuccess: () => toast.success('已经是好友了') })}>
              同意好友请求
            </Button>
          )}
          {status === 'blocked' && (
            <Button size="sm" variant="outline" onClick={() => unblock.mutate(card.userId, { onSuccess: () => toast.success('已取消拉黑') })}>
              取消拉黑
            </Button>
          )}

        </div>
        {starred && (
          <p className="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
            <Star className="size-3 fill-current" /> 星标好友
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
