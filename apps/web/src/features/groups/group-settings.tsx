import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT, type GroupView } from '@cellar/shared'

import { ShieldCheck } from '@/components/icons'
import { PersonAvatar } from './group-avatar'
import { MemberTag } from './member-tag'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { useContacts } from '@/features/friends/data'
import { api } from '@/lib/api'
import { useIsMobile } from '@/hooks/use-media'

import { useAddGroupMember, useGroupLimits, useLeaveGroup, useMuteGroup, useRemoveGroupMember, useRenameGroup, useSaveGroupLimit, useTransferGroup, useTrustGroup } from './data'

export function GroupSettings({ group, open, onOpenChange, inline }: { group: GroupView; open: boolean; onOpenChange: (open: boolean) => void; inline?: boolean }) {
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const contacts = useContacts()
  const limits = useGroupLimits(group.id, open && group.joined)
  const saveLimit = useSaveGroupLimit(group.id)
  const mute = useMuteGroup(group.id)
  const trust = useTrustGroup(group.id)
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
  const [notes, setNotes] = useState<{ pinned: string[]; memories: { id: string; text: string }[] } | null>(null)
  const [brief, setBrief] = useState('')
  const defaultPoints = limits.data?.defaultPoints ?? 0
  const ladder = [...new Set((group.tiers.length > 0 ? group.tiers : [5, 10, 25, 50]).filter((value) => value > 0 && value !== defaultPoints))].sort((a, b) => a - b)
  const stops = defaultPoints > 0 ? [...ladder, 0] : ladder
  const effective = limits.data?.points ?? defaultPoints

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

  const known = new Set(group.members.map((member) => member.userId))
  const candidates = [
    ...(contacts.data?.contacts ?? []).filter((contact) => contact.status === 'accepted'),
    ...(contacts.data?.requests ?? []),
    ...(contacts.data?.outgoing ?? []),
  ].filter((contact) => contact.status !== 'blocked' && !known.has(contact.userId))

  const savePoints = (value: number, force = false): void => {
    if (!force && value === effective) return
    saveLimit.mutate(value === 0 ? null : value, {
      onSuccess: () => toast.success(value === 0 ? `这个群用默认 ${defaultPoints} 点数/天` : `这个群每天 ${value} 点数`),
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '没存上'),
    })
  }

  const openLeave = (): void => {
    setNextOwner(others[0]?.userId ?? '')
    setLeaveOpen(true)
  }

  const loadNotes = async (): Promise<void> => {
    if (!group.joined) return
    setNotes(await api(`/api/tasks/${group.taskId}/notes`))
    setBrief((await api<{ text: string }>(`/api/tasks/${group.taskId}/brief`)).text)
  }

  const pin = async (memoryId: string, on: boolean): Promise<void> => {
    await api(`/api/tasks/${group.taskId}/notes/${memoryId}`, { method: on ? 'PUT' : 'DELETE' })
    await loadNotes()
  }

  const doLeave = (): void => {
    leave.mutate(group.owner && nextOwner ? nextOwner : undefined, {
      onSuccess: () => {
        setLeaveOpen(false)
        if (!inline) onOpenChange(false)
        navigate('/contacts', { replace: true })
      },
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '退不了'),
    })
  }

  const body = (
    <>
        {!inline && <SheetHeader className="px-0">
          <SheetTitle>群设置</SheetTitle>
        </SheetHeader>}

        {group.owner ? (
          <div className="flex items-center gap-2">
            <Input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} aria-label="群名" />
            <Button
              variant="outline"
              disabled={name.trim() === '' || name.trim() === group.name || rename.isPending}
              onClick={doRename}
            >
              重命名
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{group.name}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">改名和加人只有群主能做</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
          <span>
            <span className="flex items-center gap-2 text-sm">
              <ShieldCheck className={group.trusted ? 'size-4 text-emerald-600 dark:text-emerald-400' : 'size-4 text-muted-foreground'} />
              信任这个群
            </span>
            <span id={`trust-note-${group.id}`} className="block text-[11px] text-muted-foreground">打开后噜噜在群里不再事事先问你；替你答应的事仍会先问。</span>
          </span>
          <Switch checked={group.trusted} disabled={!group.joined || trust.isPending} onCheckedChange={(checked) => trust.mutate(checked)} aria-label="信任这个群" aria-describedby={`trust-note-${group.id}`} />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
          <span>
            <span className="block text-sm">暂停群内噜噜</span>
            <span className="block text-[11px] text-muted-foreground">打开后 @ 也不会让噜噜回。</span>
          </span>
          <Switch checked={group.muted} disabled={!group.joined} onCheckedChange={(checked) => mute.mutate(checked)} aria-label="暂停群内噜噜" />
        </div>

        {group.joined && (
          <details className="space-y-2" onToggle={(event) => {
            if ((event.target as HTMLDetailsElement).open) void loadNotes()
          }}>
            <summary className="cursor-pointer text-sm">我的噜噜</summary>
            <div className="mt-2 space-y-2">
              <textarea
                className="w-full rounded-md border bg-transparent p-2 text-xs"
                rows={3}
                maxLength={1000}
                value={brief}
                placeholder="只聊 A 项目的排期和验收。"
                onChange={(event) => setBrief(event.target.value)}
                onBlur={() => void api(`/api/tasks/${group.taskId}/brief`, { method: 'PUT', body: { text: brief } })}
              />
              {notes === null ? null : (
                <>
                  {(notes.memories.filter((row) => notes.pinned.includes(row.id))).map((row) => (
                    <div key={row.id} className="flex items-start gap-2 text-xs">
                      <span className="min-w-0 flex-1">{row.text}</span>
                      <button type="button" className="shrink-0 text-muted-foreground" onClick={() => void pin(row.id, false)}>取下</button>
                    </div>
                  ))}
                  {notes.memories.filter((row) => !notes.pinned.includes(row.id)).slice(0, 20).map((row) => (
                    <button key={row.id} type="button" className="block w-full truncate text-left text-xs text-muted-foreground" onClick={() => void pin(row.id, true)}>
                      ＋ {row.text}
                    </button>
                  ))}
                  {notes.memories.length === 0 && <p className="text-xs text-muted-foreground">还没有记着的事。</p>}
                </>
              )}
            </div>
          </details>
        )}

        <details className="space-y-2">
          <summary className="cursor-pointer text-sm">用量上限</summary>
          <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">每天最多</span>
            <span className="flex items-center gap-1 text-sm whitespace-nowrap tabular-nums">
              <Input
                inputMode="numeric"
                className="w-16 text-right"
                value={points === 0 ? '' : String(points)}
                placeholder={defaultPoints > 0 ? String(defaultPoints) : '不限'}
                disabled={!group.joined}
                onChange={(event) => setPoints(Number(event.target.value.replace(/\D/g, '')) || 0)}
                onBlur={() => savePoints(points)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  savePoints(points, true)
                }}
                aria-label="每天多少点数"
              />
              点数/天
              {defaultPoints > 0 && <span className="text-xs font-normal text-muted-foreground">（默认 {defaultPoints}）</span>}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {stops.map((value, index) => (
              <button
                key={value}
                type="button"
                disabled={!group.joined}
                aria-pressed={value === 0 ? points === 0 || points === defaultPoints : points === value}
                data-testid={index === 0 ? 'limit-min' : index === stops.length - 1 && defaultPoints > 0 ? 'limit-default' : undefined}
                className="rounded-full border px-2.5 py-1 text-xs tabular-nums text-muted-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
                onClick={() => {
                  setPoints(value)
                  savePoints(value, true)
                }}
              >
                {defaultPoints > 0 && value === 0 ? '默认' : value}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">每句约 {group.avgPoints} 点数。</p>
          </div>
        </details>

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
              <p className="py-2 text-xs text-muted-foreground">没有可加的人了。先去通讯录加好友再来邀请。</p>
            ) : (
              candidates.map((contact) => (
                <div key={contact.userId} className="flex items-center gap-2 py-1">
                  <PersonAvatar name={contact.name} userId={contact.userId} className="size-7" />
                  <span className="flex min-w-0 flex-1 items-center gap-1 text-sm">
                    <span className="truncate">{contact.name}</span>
                    {contact.status !== 'accepted' && <span className="shrink-0 text-[11px] text-muted-foreground">还不是好友</span>}
                  </span>
                  <Button size="sm" variant="outline" disabled={add.isPending} onClick={() => add.mutate(contact.userId, { onSuccess: () => toast.success('邀请了'), onError: (failure) => toast.error(failure instanceof Error ? failure.message : '邀请不了') })}>
                    邀请
                  </Button>
                </div>
              ))
            ))}
          {group.members.map((member) => (
            <div key={member.userId} className="flex items-center gap-2 py-1">
              <PersonAvatar name={member.name} userId={member.userId} className="size-7" />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
                <span className="min-w-0 truncate">{member.name}</span>
                {member.me && <MemberTag>我</MemberTag>}
                {member.owner && <MemberTag>群主</MemberTag>}
                {!member.joined && <span className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground">待加入</span>}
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
              onClick={() => transfer.mutate(transferTo, { onSuccess: () => toast.success('已转让群主'), onError: (failure) => toast.error(failure instanceof Error ? failure.message : '转不了') })}
            >
              转让群主
            </Button>
          </div>
        )}

        <Button variant="outline" className="w-full text-destructive" onClick={openLeave} disabled={leave.isPending || !group.joined}>
          {group.joined ? '退群' : '还没加入'}
          {!group.joined && <span className="text-xs font-normal text-muted-foreground">加入后才能暂停噜噜和设上限</span>}
        </Button>
    </>
  )

  // Both layouts render it: the settings page is the inline one, and the button that opens it lives in `body`.
  const leaveDialog = (
    <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{others.length === 0 ? '退了这个群就解散了' : group.owner ? '转让群主并退群' : `退出「${group.name}」？`}</DialogTitle>
        </DialogHeader>
        {group.owner && others.length > 0 && (
          <label className="space-y-1.5 text-sm">
            <span className="text-muted-foreground">将群主转让给</span>
            <Select value={nextOwner} onValueChange={setNextOwner}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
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
  )

  if (inline) return <Sheet open><div className="space-y-4">{body}</div>{leaveDialog}</Sheet>

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={mobile ? 'bottom' : 'right'}
        className={mobile ? 'max-h-[88dvh] overflow-y-auto rounded-t-2xl px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]' : 'w-[400px] overflow-y-auto px-4 pb-4 sm:max-w-[400px]'}
      >
        {body}
      </SheetContent>
      {leaveDialog}
    </Sheet>
  )
}
