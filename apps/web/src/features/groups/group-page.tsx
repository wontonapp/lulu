import { ArrowLeft, BellOff, Bell, Paperclip, Paw, Send, Settings, UserRound } from '@/components/icons'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import type { GroupMentionView, GroupMessageView, GroupView } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { useTyping } from '@/hooks/use-typing'
import { RailShell } from '@/features/agents/rail-shell'
import { Button } from '@/components/ui/button'
import { formatRelative } from '@/lib/format'
import { uploadToTask, useUnreadBoundary, type UnreadBoundary } from '@/features/tasks/queries'
import { usePendingSends } from '@/lib/pending-send'
import { describeError } from '@/lib/errors'
import { api } from '@/lib/api'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import { cn } from '@/lib/utils'

import { useGroup, useJoinGroup, useMuteGroup, useSendGroupMessage } from './data'
import { GroupMosaic } from './group-avatar'
import { MentionInput, type MentionOption } from './mention-input'

const MAX_MENTIONS = 2
const MAX_CHARS = 2_000

function mentionedIds(text: string, group: GroupView): string[] {
  const out: string[] = []
  for (const match of text.matchAll(/@\[(?:user|lulu):([^\]]+)\]/g)) if (!out.includes(match[1]!)) out.push(match[1]!)
  const plain = text.replace(/@\[(?:user|lulu):[^\]]+\]/g, ' ')
  for (const match of plain.matchAll(/@([^\s@，。,.!?！？:：]{1,40})/g)) {
    const token = match[1]!
    const member = group.members.find((row) => row.joined && (token === row.name || token === row.agentName || token === row.username || (row.name !== '' && token.startsWith(row.name))))
    if (member && !out.includes(member.userId)) out.push(member.userId)
  }
  return out
}

function RichText({ text, mentions }: { text: string; mentions: GroupMentionView[] }) {
  if (mentions.length === 0) return <>{text}</>
  const codes = new Map(mentions.map((mention) => [mention.token, mention]))
  return (
    <>
      {text.split(/(@\[(?:user|lulu):[^\]]+\])/g).map((part, index) => {
        const found = /^@\[([^\]]+)\]$/.exec(part)
        const mention = found ? codes.get(found[1]!) : undefined
        if (!mention) return <span key={`${part}-${index}`}>{part}</span>
        return (
          <span key={`${part}-${index}`} className={cn('font-medium', mention.gone && 'font-normal text-muted-foreground')}>
            {mention.agent && <Paw className="mr-0.5 inline size-3 -translate-y-px text-icon-lulu" />}
            @{mention.name}
          </span>
        )
      })}
    </>
  )
}

function AgentAvatarStack({ image, name }: { image: string | null; name: string }) {
  return <AgentAvatar src={image} name={name} className="size-7" />
}

function Message({ message, group, taskId, anchor }: { message: GroupMessageView; group: GroupView; taskId: string; anchor?: string }) {
  const [open, setOpen] = useState(false)
  const mark = anchor ? { 'data-unread-anchor': anchor } : {}
  if (message.role === 'system') {
    return (
      <p data-role="system" data-testid="group-message" {...mark} className="scroll-mt-14 px-4 py-0.5 text-center text-[11px] text-muted-foreground">
        <RichText text={message.text} mentions={message.mentions} />
      </p>
    )
  }
  const lines = message.text.split('\n')
  const long = lines.length > 6
  const shown = long && !open ? lines.slice(0, 6).join('\n') : message.text
  const member = message.sender ? group.members.find((row) => row.userId === message.sender!.userId) : undefined
  return (
    <div data-role={message.agent ? 'agent' : 'user'} data-testid="group-message" {...mark} className={cn('scroll-mt-14 flex items-start gap-2', message.mine && 'flex-row-reverse')}>
      <AgentAvatarStack image={message.sender?.image ?? null} name={message.sender?.name ?? ''} />
      <div className={cn('max-w-[80%]', message.mine && 'items-end text-right')}>
        <p className={cn('mb-0.5 flex items-center gap-1 text-[11px] text-muted-foreground', message.mine && 'justify-end')}>
          {message.agent ? (
            <span className="inline-flex items-center gap-1">
              <Paw className="size-3 text-icon-lulu" />
              {message.sender?.agentName ?? ''}
            </span>
          ) : (
            message.sender?.name ?? ''
          )}
        </p>
        <div
          className={cn(
            'inline-block rounded-xl px-3.5 py-2 text-left text-sm whitespace-pre-wrap',
            message.mine && !message.agent ? 'rounded-br-[6px] bg-secondary' : 'rounded-bl-[6px] border bg-card',
          )}
        >
          <RichText text={shown} mentions={message.mentions} />
          {long && (
            <button type="button" className="ml-1 align-baseline text-[11px] text-muted-foreground underline" onClick={() => setOpen((value) => !value)}>
              {open ? '收起' : '展开'}
            </button>
          )}
        </div>
        {message.attachments.length > 0 && (
          <p className={cn('mt-0.5 text-[11px] text-muted-foreground', message.mine && 'text-right')}>
            {message.attachments.map((file) => (
              <a
                key={file}
                href={`/api/tasks/${encodeURIComponent(taskId)}/files/content?path=${encodeURIComponent(file)}`}
                target="_blank"
                rel="noreferrer"
                className="mr-2 text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
              >
                {file.split('/').at(-1)}
              </a>
            ))}
          </p>
        )}
        <p className={cn('mt-0.5 text-[10px] text-muted-foreground', message.mine && 'text-right')}>
          {formatRelative(message.createdAt)}
          {message.agent && (!member || !member.joined) && <span className="ml-1">· 它的主人已退群</span>}
        </p>
      </div>
    </div>
  )
}

export function GroupPage() {
  const { groupId = '' } = useParams()
  const navigate = useNavigate()
  const boundary = useUnreadBoundary<UnreadBoundary>(`group:${groupId}`, async () => (await api<{ group: GroupView }>(`/api/groups/${encodeURIComponent(groupId)}?peek=1`)).group)
  const group = useGroup(groupId, boundary?.readAt ?? null, boundary !== null)
  const send = useSendGroupMessage(groupId)
  const mute = useMuteGroup(groupId)
  const join = useJoinGroup(groupId)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const [settings, setSettings] = useState(false)
  const pending = usePendingSends(async (text, files, clientId, typingNow) => {
    const uploaded = files.length > 0 ? await uploadToTask(data?.taskId ?? '', files) : []
    await send.mutateAsync({ text, clientId, typing: typingNow, ...(uploaded.length > 0 ? { attachments: uploaded } : {}) })
  }, groupId ? `group:${groupId}` : undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const typing = useTyping(group.data?.group.taskId)
  const data = group.data?.group

  const [older, setOlder] = useState<GroupMessageView[]>([])

  useEffect(() => setOlder([]), [groupId])

  // Pages pulled for the jump join the live window, in order and once each.
  const items = useMemo(() => {
    const seen = new Map<string, GroupMessageView>()
    for (const row of [...older, ...(data?.messages ?? [])]) if (!seen.has(row.id)) seen.set(row.id, row)
    return [...seen.values()].sort((a, b) => a.seq - b.seq)
  }, [older, data?.messages])
  const anchorId = boundary?.firstUnreadId ?? null
  const loadAnchor = useCallback(async () => {
    if (!anchorId) return
    let rows = items
    for (let page = 0; page < 40; page += 1) {
      if (rows.some((row) => row.id === anchorId)) return
      const oldest = rows[0]?.seq
      if (oldest === undefined) break
      const olderPage = await api<{ messages: GroupMessageView[] }>(`/api/groups/${encodeURIComponent(groupId)}/messages`, {
        query: { before: oldest, limit: 100 },
      })
      if (olderPage.messages.length === 0) break
      setOlder((current) => [...olderPage.messages, ...current])
      rows = [...olderPage.messages, ...rows]
    }
    throw new Error('未读消息没加载出来')
  }, [anchorId, groupId, items])
  const jump = useUnreadJump({ count: boundary?.unread ?? 0, anchorId, viewport, loadAnchor })
 
   useLayoutEffect(() => {
    const node = viewport.current
    if (node) node.scrollTop = node.scrollHeight
  }, [data?.messages.length, data?.typing.length])

  useLayoutEffect(() => {
    const node = viewport.current
    if (node) node.scrollTop = node.scrollHeight
  }, [pending.items.length])

  if (group.isPending) {
    return (
      <RailShell active="chat">
        <p className="grid h-full place-items-center text-sm text-muted-foreground">打开群聊中</p>
      </RailShell>
    )
  }
  if (!data) {
    return (
      <RailShell active="chat">
        <p className="grid h-full place-items-center text-sm text-muted-foreground">群打不开，可能已经解散</p>
      </RailShell>
    )
  }

  const joined = group.data!.group.joined
  const mentions = mentionedIds(text, data)
  const options: MentionOption[] = data.members.filter((member) => member.joined).flatMap((member) => [
    { token: `user:${member.userId}`, label: member.name, image: member.image, agent: false },
    { token: `lulu:${member.userId}`, label: member.agentName, image: member.image, agent: true },
  ])
  const canSend = text.trim() !== '' && !sending


  const callMine = (): void => {
    const mine = data.members.find((member) => member.me)
    if (!mine) return
    if (mentions.includes(mine.userId)) return
    if (mentions.length >= MAX_MENTIONS) {
      toast.error(`一次最多叫 ${MAX_MENTIONS} 只噜噜`)
      return
    }
    setText((current) => `${current}${current === '' || current.endsWith(' ') ? '' : ' '}@[lulu:${mine.userId}] `)
  }

  const submit = async (): Promise<void> => {
    const value = text.trim()
    if (value === '' || sending) return
    if (value.length > MAX_CHARS) {
      toast.error(`一条最多 ${MAX_CHARS} 字`)
      return
    }
    if (mentions.length > MAX_MENTIONS) {
      toast.error(`一次最多叫 ${MAX_MENTIONS} 只噜噜`)
      return
    }
    setSending(true)
    const outgoing = files
    // The bubble owns the sentence now; the box empties at once.
    setText('')
    setFiles([])
    try {
      await pending.submit(value, outgoing, typing.recent())
      typing(false)
    } catch {
      // The bubble marks itself; no extra toast.
    } finally {
      setSending(false)
    }
  }

  return (
    <RailShell active="chat">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2">
          <Button variant="ghost" size="icon" className="size-8 md:hidden" onClick={() => navigate('/contacts')} aria-label="回通讯录">
            <ArrowLeft />
          </Button>
          <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => navigate(`/group/${groupId}/settings`)}>
            <GroupMosaic images={data.members.filter((member) => member.joined).map((member) => member.image).filter((image): image is string => image !== null)} name={data.name} className="size-9" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{data.name}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {data.typing.length > 0 ? `${data.typing.join('、')}正在输入…` : `${data.members.filter((member) => member.joined).length} 人${data.muted ? ' · 已静音' : ''}`}
              </span>
            </span>
          </button>
          {joined && (
            <Button variant="ghost" size="icon" className={cn('size-8', data.muted && 'text-muted-foreground')} onClick={() => mute.mutate(!data.muted)} aria-label={data.muted ? '取消静音' : '静音所有噜噜'}>
              {data.muted ? <BellOff /> : <Bell />}
            </Button>
          )}
          <Button variant="ghost" size="icon" className="size-8" onClick={() => navigate(`/group/${groupId}/settings`)} aria-label="群设置">
            <Settings />
          </Button>
        </header>

        {!joined && (
          <div className="m-4 space-y-3 rounded-xl border p-4 text-sm">
            <p>
              <span className="font-medium">{data.name}</span> 有人拉你进群，{data.members.filter((member) => member.joined).length} 人在里面。
            </p>
            <p className="text-xs text-muted-foreground">点「加入」才进群；进群后 @ 谁，才由 TA 的噜噜回。</p>
            <Button disabled={join.isPending} onClick={() => join.mutate(undefined, { onError: (failure) => toast.error(failure instanceof Error ? failure.message : '进不去') })}>
              加入
            </Button>
          </div>
        )}

        {joined && (
          <>
            <div className="relative min-h-0 flex-1">
              {jump.visible && (
                <div className="pointer-events-none absolute inset-x-0 top-0 z-10 mx-auto flex w-full max-w-2xl justify-end bg-gradient-to-b from-background via-background/90 to-transparent px-3 pt-2 pb-3 md:px-6">
                  <UnreadCapsule count={boundary?.unread ?? 0} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} />
                </div>
              )}
              <div ref={viewport} data-group-thread className="scrollbar-thin h-full overflow-y-auto px-3 pt-11 pb-3">
                <div className="mx-auto flex max-w-2xl flex-col gap-3">
                  {items.length === 0 && pending.items.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">群里还很安静。</p>}
                  {items.map((message) => (
                    <Fragment key={message.id}>
                      {jump.marked && message.id === anchorId && <UnreadDivider />}
                      <Message message={message} group={data} taskId={data.taskId} {...(message.id === anchorId ? { anchor: message.id } : {})} />
                    </Fragment>
                  ))}
                  {pending.items.map((item) => (
                    <div key={item.clientId} data-pending={item.status} className="flex justify-end">
                      <div className="max-w-[80%] text-right">
                        <div className="inline-block rounded-xl rounded-br-[6px] bg-secondary px-3.5 py-2 text-left text-sm whitespace-pre-wrap">{item.text}</div>
                        {item.files.length > 0 && <p className="mt-0.5 text-[11px] text-muted-foreground">{item.files.map((file) => file.name).join('、')}</p>}
                        {item.status === 'sending' ? (
                          <p className="mt-0.5 text-[10px] text-muted-foreground">发送中…</p>
                        ) : (
                          <button type="button" className="mt-0.5 text-[11px] text-warn hover:underline" onClick={() => void pending.retry(item.clientId).catch(() => undefined)}>
                            还没发出去 · 重试
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {data.typing.map((name) => (
                    <p key={name} className="pl-9 text-xs text-muted-foreground">
                      {name} 正在输入<span className="animate-pulse">…</span>
                    </p>
                  ))}
                </div>
              </div>
            </div>

            <div className="relative shrink-0 px-3 pt-1 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
              {data.muted && <p className="mb-1 px-1 text-[11px] text-muted-foreground">群里噜噜已静音，@ 也不叫醒。</p>}
              {files.length > 0 && (
                <p className="mb-1 px-1 text-[11px] text-muted-foreground">
                  {files.map((file) => file.name).join('、')} <button type="button" className="underline" onClick={() => setFiles([])}>去掉</button>
                </p>
              )}
              <div className="mx-auto max-w-2xl rounded-2xl border bg-card p-1.5 shadow-sm focus-within:border-ring/60">
                <MentionInput
                  value={text}
                  onChange={(value: string) => {
                    setText(value)
                    typing(value !== '')
                  }}
                  onSubmit={() => void submit()}
                  options={options}
                  placeholder={data.muted ? '发消息，噜噜已静音' : '发消息，@ 叫人'}
                />
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" className="size-9 shrink-0 rounded-full text-muted-foreground md:size-8" onClick={() => fileInput.current?.click()} aria-label="加文件">
                    <Paperclip />
                  </Button>
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(event) => {
                      setFiles([...(event.target.files ?? [])].slice(0, 10))
                      event.target.value = ''
                    }}
                  />
                  <Button variant="ghost" size="sm" className="h-9 shrink-0 rounded-full px-2.5 text-xs text-muted-foreground md:h-8" onClick={callMine} aria-label="叫我的噜噜">
                    <UserRound /> @我的噜噜
                  </Button>
                  <Button size="icon" className="ml-auto size-9 shrink-0 rounded-full md:size-8" data-track="group.send" onClick={() => void submit()} disabled={!canSend} aria-label="发送">
                    <Send />
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </RailShell>
  )
}
