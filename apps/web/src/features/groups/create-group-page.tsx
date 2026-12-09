import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { PageHeader } from '@/components/page-header'
import { AgentAvatar } from '@/features/agents/avatar'
import { RailShell } from '@/features/agents/rail-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useContacts } from '@/features/friends/data'
import { cn } from '@/lib/utils'

import { useCreateGroup } from './data'

export function MemberRow({ name, username, image, on, pending, onToggle }: { name: string; username: string; image: string | null; on: boolean; pending?: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} className={cn('flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted', on && 'bg-muted')}>
      <span className={cn('grid size-4 shrink-0 place-items-center rounded border text-[10px]', on && 'border-primary bg-primary text-primary-foreground')}>{on ? '✓' : ''}</span>
      <AgentAvatar src={image} name={name} className="size-7" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {pending && <span className="shrink-0 text-[11px] text-muted-foreground">还不是好友</span>}
      <span className="shrink-0 text-[11px] text-muted-foreground">@{username}</span>
    </button>
  )
}

/** Full page so the friend list scrolls with the page, not inside a dialog. */
export function CreateGroupPage() {
  const contacts = useContacts()
  const create = useCreateGroup()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const friends = [
    ...(contacts.data?.contacts ?? []).filter((contact) => contact.status === 'accepted'),
    ...(contacts.data?.requests ?? []),
    ...(contacts.data?.outgoing ?? []),
  ].filter((contact) => contact.status !== 'blocked')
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
        onSuccess: (result) => navigate(`/group/${result.groupId}`, { replace: true }),
        onError: (failure) => toast.error(failure instanceof Error ? failure.message : '建群失败'),
      },
    )
  }

  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="建群" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <Input value={name} maxLength={40} placeholder="群名，比如 周五午饭" onChange={(event) => setName(event.target.value)} />
          <h2 className="mt-5 mb-1.5 text-sm text-muted-foreground">成员 {picked.length + 1} / 10</h2>
          {contacts.isPending && <p className="py-6 text-center text-xs text-muted-foreground">加载中</p>}
          {friends.length === 0 && contacts.isSuccess && <p className="py-6 text-center text-xs text-muted-foreground">还没有好友，先去通讯录加。</p>}
          <div className="space-y-0.5">
            {friends.map((friend) => (
              <MemberRow key={friend.userId} name={friend.name} username={friend.username} image={friend.image} on={picked.includes(friend.userId)} pending={friend.status !== 'accepted'} onToggle={() => toggle(friend.userId)} />
            ))}
          </div>
        </div>
        <div className="shrink-0 border-t px-4 py-3">
          <Button className="w-full" disabled={!canSubmit || create.isPending} onClick={submit}>
            建群
          </Button>
        </div>
      </div>
    </RailShell>
  )
}
