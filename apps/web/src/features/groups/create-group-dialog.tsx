import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useContacts } from '@/features/friends/data'
import { cn } from '@/lib/utils'

import { useCreateGroup } from './data'

export function MemberRow({ name, username, image, on, onToggle }: { name: string; username: string; image: string | null; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted', on && 'bg-muted')}>
      <span className={cn('grid size-4 shrink-0 place-items-center rounded border text-[10px]', on && 'border-primary bg-primary text-primary-foreground')}>{on ? '✓' : ''}</span>
      <AgentAvatar src={image} name={name} className="size-7" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">@{username}</span>
    </button>
  )
}

/** Pick friends and a name; checked people get an invite, not membership. */
export function CreateGroupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const contacts = useContacts()
  const create = useCreateGroup()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const friends = (contacts.data?.contacts ?? []).filter((contact) => contact.status === 'accepted')
  const canSubmit = name.trim() !== '' && picked.length >= 1

  const toggle = (userId: string): void => {
    setPicked((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]))
  }

  const submit = (): void => {
    if (!canSubmit || create.isPending) return
    if (isReservedName(name.trim())) {
      toast.error(RESERVED_NAME_HINT)
      return
    }
    create.mutate(
      { name: name.trim(), memberIds: picked },
      {
        onSuccess: (result) => {
          onOpenChange(false)
          setName('')
          setPicked([])
          navigate(`/group/${result.groupId}`)
        },
        onError: (failure) => toast.error(failure instanceof Error ? failure.message : '建群失败'),
      },
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>建一个群</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <Input value={name} maxLength={40} placeholder="群名，比如 周五午饭" onChange={(event) => setName(event.target.value)} />
          <p className="text-xs text-muted-foreground">最多 10 人。</p>
          <div className="max-h-64 overflow-y-auto">
            {friends.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">还没有好友。</p>}
            {friends.map((friend) => (
              <MemberRow key={friend.userId} name={friend.name} username={friend.username} image={friend.image} on={picked.includes(friend.userId)} onToggle={() => toggle(friend.userId)} />
            ))}
          </div>
        </div>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-muted-foreground">{picked.length + 1} / 10 人</span>
          <Button disabled={!canSubmit || create.isPending} onClick={submit}>
            建群
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
