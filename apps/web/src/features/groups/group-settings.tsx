import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT, type GroupView } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { useContacts } from '@/features/friends/data'
import { useIsMobile } from '@/hooks/use-media'

import { useAddGroupMember, useGroupLimits, useLeaveGroup, useMuteGroup, useRemoveGroupMember, useRenameGroup, useSaveGroupLimit, useTransferGroup } from './data'

export function GroupSettings({ group, open, onOpenChange, inline }: { group: GroupView; open: boolean; onOpenChange: (open: boolean) => void; inline?: boolean }) {
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const contacts = useContacts()
  const limits = useGroupLimits(group.id, open && group.joined)
  const saveLimit = useSaveGroupLimit(group.id)
  const mute = useMuteGroup(group.id)
  const rename = useRenameGroup(group.id)
  const leave = useLeaveGroup(group.id)
  const add = useAddGroupMember(group.id)
  const remove = useRemoveGroupMember(group.id)
  const transfer = useTransferGroup(group.id)
  const [name, setName] = useState(group.name)
  const [points, setPoints] = useState(0)
  const [adding, setAdding] = useState(false)
  const others = group.members.filter((member) => member.joined && !member.me)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [nextOwner, setNextOwner] = useState('')
  const [transferTo, setTransferTo] = useState('')
  const defaultPoints = limits.data?.defaultPoints ?? 0
  const ladder = [...new Set((group.tiers.length > 0 ? group.tiers : [5, 10, 25, 50]).filter((value) => value > 0 && value !== defaultPoints))].sort((a, b) => a - b)
  const stops = defaultPoints > 0 ? [...ladder, 0] : ladder
  const defaultStop = defaultPoints > 0 ? stops.length - 1 : 0
  const effective = limits.data?.points ?? defaultPoints
  const tierIndex = points === 0 || points === defaultPoints ? defaultStop : Math.max(0, stops.reduce((best, value, index) => (index === defaultStop ? best : Math.abs(value - points) < Math.abs(stops[best]! - points) ? index : best), 0))

  const doRename = (): void => {
    const next = name.trim()
    if (!next || next === group.name || rename.isPending) return
    if (isReservedName(next)) {
      toast.error(RESERVED_NAME_HINT)
      return
    }
    rename.mutate(next, { onSuccess: () => toast.success('群名改好了'), onError: (failure) => toast.error(failure instanceof Error ? failure.message : '改不了') })
  }

  useEffect(() => setName(group.name), [group.name])
  useEffect(() => {
    if (limits.data) setPoints(limits.data.points ?? limits.data.defaultPoints)
  }, [limits.data])

  const candidates = (contacts.data?.contacts ?? []).filter(
    (contact) => contact.status === 'accepted' && !group.members.some((member) => member.userId === contact.userId),
  )

  const savePoints = (value: number, force = false): void => {
    if (!force && value === effective) return
    saveLimit.mutate(value === 0 ? null : value, {
      onSuccess: () => toast.success(value === 0 ? `这个群用默认 ${defaultPoints} 点/天` : `这个群每天 ${value} 点`),
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '没存上'),
    })
  }

  const openLeave = (): void => {
    setNextOwner(others[0]?.userId ?? '')
    setLeaveOpen(true)
  }

  const doLeave = (): void => {
    leave.mutate(group.owner && nextOwner ? nextOwner : undefined, {
      onSuccess: () => {
        setLeaveOpen(false)
        onOpenChange(false)
        navigate('/contacts')
      },
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '退不了'),
    })
  }

  const body = (
    <>
        {!inline && <SheetHeader className="px-0">
          <SheetTitle>群设置</SheetTitle>
        </SheetHeader>}

        {group.owner && (
          <div className="flex items-center gap-2">
            <Input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} aria-label="群名" />
            <Button
              variant="outline"
              disabled={name.trim() === '' || name.trim() === group.name || rename.isPending}
              onClick={doRename}
            >
              改名
            </Button>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
          <span>
            <span className="block text-sm">静音所有噜噜</span>
            <span className="block text-[11px] text-muted-foreground">开着时 @ 也不叫醒。</span>
          </span>
          <Switch checked={group.muted} disabled={!group.joined} onCheckedChange={(checked) => mute.mutate(checked)} aria-label="静音所有噜噜" />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm">我给这个群的上限</span>
            <span className="flex items-center gap-1 text-sm tabular-nums">
              <Input
                inputMode="numeric"
                className="w-16 text-right"
                value={points === 0 ? '' : String(points)}
                placeholder={defaultPoints > 0 ? `默认 ${defaultPoints}` : '不限'}
                disabled={!group.joined}
                onChange={(event) => setPoints(Number(event.target.value.replace(/\D/g, '')) || 0)}
                onBlur={() => savePoints(points)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  savePoints(points, true)
                }}
                aria-label="每天多少点"
              />
              点/天
            </span>
          </div>
          <Slider
            min={0}
            max={Math.max(0, stops.length - 1)}
            step={1}
            value={[tierIndex]}
            onValueChange={([value]) => setPoints(defaultPoints > 0 && value === defaultStop ? 0 : stops[value ?? 0] ?? 0)}
            onValueCommit={([value]) => savePoints(defaultPoints > 0 && value === defaultStop ? 0 : stops[value ?? 0] ?? 0)}
            disabled={!group.joined}
            aria-label="每天额度档位"
          />
          <div className="flex justify-between text-[11px] text-muted-foreground">
            <span>少</span>
            <span>默认</span>
          </div>
          <p className="text-[11px] text-muted-foreground">每句约 {group.avgPoints} 点。</p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-sm">成员 {group.members.filter((member) => member.joined).length} / 10</span>
            {group.owner && group.members.length < 10 && (
              <Button variant="outline" size="sm" onClick={() => setAdding((value) => !value)}>
                {adding ? '收起' : '加人'}
              </Button>
            )}
          </div>
          {adding &&
            (candidates.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">没有可加的好友了。</p>
            ) : (
              candidates.map((contact) => (
                <div key={contact.userId} className="flex items-center gap-2 py-1">
                  <AgentAvatar src={contact.image} name={contact.name} className="size-7" />
                  <span className="min-w-0 flex-1 truncate text-sm">{contact.name}</span>
                  <Button size="sm" variant="outline" disabled={add.isPending} onClick={() => add.mutate(contact.userId, { onSuccess: () => toast.success('邀请了') })}>
                    邀请
                  </Button>
                </div>
              ))
            ))}
          {group.members.map((member) => (
            <div key={member.userId} className="flex items-center gap-2 py-1">
              <AgentAvatar src={member.image} name={member.name} className="size-7" />
              <span className="min-w-0 flex-1 truncate text-sm">
                {member.name}
                {member.me && <span className="ml-1 text-[11px] text-muted-foreground">你</span>}
                {member.owner && <span className="ml-1 rounded bg-muted px-1 text-[10px] text-muted-foreground">群主</span>}
                {!member.joined && <span className="ml-1 text-[11px] text-muted-foreground">等加入</span>}
              </span>
              {group.owner && !member.me && (
                <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={remove.isPending} onClick={() => remove.mutate(member.userId, { onSuccess: () => toast.success('移出了') })}>
                  移出
                </Button>
              )}
            </div>
          ))}
        </div>

        {group.owner && others.length > 0 && (
          <div className="flex items-center gap-2">
            <Select value={transferTo} onValueChange={setTransferTo}>
              <SelectTrigger className="min-w-0 flex-1"><SelectValue placeholder="转让给谁" /></SelectTrigger>
              <SelectContent>
                {others.map((member) => <SelectItem key={member.userId} value={member.userId}>{member.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              disabled={!transferTo || transfer.isPending}
              onClick={() => transfer.mutate(transferTo, { onSuccess: () => toast.success('群主转让了'), onError: (failure) => toast.error(failure instanceof Error ? failure.message : '转不了') })}
            >
              转让群主
            </Button>
          </div>
        )}

        <Button variant="outline" className="w-full text-destructive" onClick={openLeave} disabled={leave.isPending || !group.joined}>
          {group.joined ? '退群' : '还没加入'}
          {!group.joined && <span className="text-xs font-normal text-muted-foreground">加入后才能静音和设上限</span>}
        </Button>
    </>
  )

  if (inline) return <Sheet open><div className="space-y-4">{body}</div></Sheet>

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={mobile ? 'bottom' : 'right'}
        className={mobile ? 'max-h-[88dvh] overflow-y-auto rounded-t-2xl px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]' : 'w-[400px] overflow-y-auto px-4 pb-4 sm:max-w-[400px]'}
      >
        {body}
      </SheetContent>
      <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{others.length === 0 ? '退了这个群就解散了' : group.owner ? '退群并把群主交出去' : `退出「${group.name}」？`}</DialogTitle>
          </DialogHeader>
          {group.owner && others.length > 0 && (
            <label className="space-y-1.5 text-sm">
              <span className="text-muted-foreground">你走了以后群主交给</span>
              <Select value={nextOwner} onValueChange={setNextOwner}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {others.map((member) => <SelectItem key={member.userId} value={member.userId}>{member.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
          )}
          <p className="text-sm text-muted-foreground">
            {group.owner ? (others.length > 0 ? '你退出后由 TA 接手。' : '这是最后一个人，退群后消息也没了。') : others.length === 0 ? '这是最后一个人，退群后消息也没了。' : '退出后不再收到群消息。'}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLeaveOpen(false)}>再想想</Button>
            <Button onClick={doLeave} disabled={leave.isPending || (group.owner && others.length > 0 && nextOwner === '')}>退群</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Sheet>
  )
}
