import { PauseLulus, Paw, ResumeLulus, Settings } from '@/components/icons'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import type { GroupMentionView, GroupMessageView, GroupView } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { useTyping } from '@/hooks/use-typing'
import { RailShell } from '@/features/agents/rail-shell'
import { BackButton, BAR_BUTTON, BAR_SUBTITLE, BAR_TITLE, FloatingBar, PageHeader, TOP_MARGIN, TOP_ROOM } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { uploadToTask, useConfirmRead, useUnreadAnchor } from '@/features/tasks/queries'
import { usePendingSends, type SendResult } from '@/lib/pending-send'
import { Bubble, DayDivider, dayOf, BUBBLE_MINE, BUBBLE_THEIRS } from '@/features/chat/bubble'
import { FoldLong } from '@/features/agents/fold-long'
import { SendState } from '@/features/chat/send-state'
import { useMe } from '@/features/auth/session'
import { describeError } from '@/lib/errors'
import { api } from '@/lib/api'
import { noticeText } from '@/features/chat/notice'
import { ReactionBadges } from '@/features/chat/reaction-badges'
import { ImageMessage, isImageOnly } from '@/features/chat/image-message'
import { StatusStrip } from '@/features/agents/safety'
import { useKeepPlace } from '@/features/chat/keep-place'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import { ReadWater, WaterBubble, WaterRow, tintHue } from '@/features/chat/read-water'
import { MentionCapsule, MentionLine, NewMessagesCapsule, useMentionJump } from '@/features/chat/capsules'
import { cn } from '@/lib/utils'

import { groupsKey, useGroup, useJoinGroup, useMuteGroup, useSendGroupMessage } from './data'
import { GroupMosaic, PersonAvatar } from './group-avatar'
import { SentFileTiles } from '@/features/chat/attachment-tile'
import { ChatComposer, type ComposerPayload } from '@/features/chat/chat-composer'
import { PendingFiles } from '@/features/chat/pending-files'
import { groupPhase, type GroupPhase } from '@/features/chat/composer-actions'

import { MentionInput, type MentionHandle, type MentionOption } from './mention-input'
import { dock } from '@/features/shell/dock'
import { Docked } from '@/features/shell/docked'
import { useKeyboard } from '@/features/shell/screen'

const GROUP_HINTS: Record<GroupPhase, string> = { idle: '发消息，@ 人或噜噜', paused: '发消息，噜噜已暂停' }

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

/** Codes and the repeated author prefix are prompt plumbing, not chat text. */
function plainText(text: string, author: string, dropName: boolean): string {
  let value = text.replace(/\s*\((?:lulu|user):[^)]+\)/g, '')
  if (dropName && author !== '') {
    const escaped = author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    value = value.replace(new RegExp(`^\\s*@?${escaped}\\s*[:：]\\s*`), '')
  }
  return value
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

function SpeakerAvatar({ image, name, agent, userId }: { image: string | null; name: string; agent: boolean; userId?: string }) {
  if (!agent) return <PersonAvatar name={name} {...(userId ? { userId } : {})} className="size-7" />
  return (
    <span className="relative shrink-0">
      <AgentAvatar src={image} name={name} className="size-7" />
      <span data-ai="1" aria-hidden className="absolute -right-0.5 -bottom-0.5 grid size-3.5 place-items-center rounded-full bg-background ring-1 ring-border">
        <Paw className="size-2" />
      </span>
    </span>
  )
}

function Message({ message, group, taskId, anchor, mentionAnchor }: { message: GroupMessageView; group: GroupView; taskId: string; anchor?: string; mentionAnchor?: string }) {
  const mark = { ...(anchor ? { 'data-unread-anchor': anchor } : {}), ...(mentionAnchor ? { 'data-mention-anchor': mentionAnchor } : {}) }
  if (message.role === 'system' || (message.role === 'assistant' && !message.sender) || (message.notice && !message.agent)) {
    return (
      <div data-role="system" data-notice={message.notice ?? undefined} data-testid="group-message" data-seq={message.seq} {...mark} className={cn(TOP_MARGIN, 'px-4 py-0.5 text-center text-[11px] text-muted-foreground')}>
        <RichText text={noticeText(message.notice, message.noticeArg, message.text)} mentions={message.mentions} />
        {message.notice === 'safety_unavailable' && message.noticeArg && (
          <details className="ml-1 inline align-baseline"><summary className="inline cursor-pointer">详情</summary><span className="ml-1">{message.noticeArg}</span></details>
        )}
      </div>
    )
  }
  const author = message.agent ? message.sender?.agentName ?? '' : message.sender?.name ?? ''
  const shown = plainText(message.text, author, message.agent)
  const member = message.sender ? group.members.find((row) => row.userId === message.sender!.userId) : undefined
  // Own human messages stay default; my own Agent still wears its color.
  const water = message.mine && !message.agent ? null : { seq: message.seq, hue: message.agent ? tintHue(message.sender?.userId ?? message.id) : 'person' }
  return (
    <div data-role={message.agent ? 'agent' : 'user'} data-testid="group-message" data-seq={message.seq} {...mark} className={cn(TOP_MARGIN, 'flex items-start gap-2', message.mine && 'flex-row-reverse')}>
      <SpeakerAvatar image={message.sender?.image ?? null} name={(message.agent ? message.sender?.agentName : message.sender?.name) ?? ''} agent={message.agent} {...(message.sender ? { userId: message.sender.userId } : {})} />
      <div className={cn('max-w-[80%] min-w-0', message.mine && 'items-end text-right')}>
        <p className={cn('mb-0.5 flex items-center gap-1 text-[11px] text-muted-foreground', message.mine && 'justify-end')}>
          {message.agent ? (
            <span className="inline-flex items-center gap-1">
              <Paw className="size-3 shrink-0 text-icon-lulu" />
              {message.sender?.agentName ?? ''}
            </span>
          ) : (
            message.sender?.name ?? ''
          )}
        </p>
        {isImageOnly(shown, message.attachments) ? (
          <WaterRow waterKey={message.id} seq={water?.seq} hue={water?.hue}>
            <ImageMessage taskId={taskId} paths={message.attachments} at={message.createdAt} delivery={message.mine && message.role === 'user' ? (message.read ? 'read' : 'delivered') : undefined} />
          </WaterRow>
        ) : (
          <>
            <WaterBubble
              data-testid="group-bubble"
              waterKey={message.id}
              seq={water?.seq}
              hue={water?.hue}
              at={message.createdAt}
              copy={message.notice ? noticeText(message.notice, message.noticeArg, message.text) : shown}
              {...(message.mine && message.role === 'user' ? { delivery: message.read ? ('read' as const) : ('delivered' as const) } : {})}
              className={cn(message.mine && !message.agent ? BUBBLE_MINE : BUBBLE_THEIRS, 'inline-block max-w-full text-left whitespace-pre-wrap')}
            >
              <FoldLong>
                <RichText text={message.notice ? noticeText(message.notice, message.noticeArg, message.text) : shown} mentions={message.mentions} />
              </FoldLong>
            </WaterBubble>
            {message.attachments.length > 0 && (
              <p className={cn('mt-0.5 text-[11px] text-muted-foreground', message.mine && 'text-right')}>
                {message.attachments.map((file) => (
                  <a key={file} href={`/api/tasks/${encodeURIComponent(taskId)}/files/content?path=${encodeURIComponent(file)}`} target="_blank" rel="noreferrer" className="mr-2 text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground">{file.split('/').at(-1)}</a>
                ))}
              </p>
            )}
          </>
        )}
        {(message.reactions?.length ?? 0) > 0 && <ReactionBadges reactions={message.reactions ?? []} align={message.mine ? 'end' : 'start'} className="mt-1" />}
        {message.agent && (!member || !member.joined) && <p className={cn('mt-0.5 text-[10px] text-muted-foreground', message.mine && 'text-right')}>它的主人已退群</p>}
      </div>
    </div>
  )
}

export function GroupPage() {
  const { groupId = '' } = useParams()
  const keyboard = useKeyboard()
  const navigate = useNavigate()
  const group = useGroup(groupId)
  const send = useSendGroupMessage(groupId)
  const mute = useMuteGroup(groupId)
  const join = useJoinGroup(groupId)
  const [text, setText] = useState('')
  const me = useMe()
  const pending = usePendingSends(async (text, files, clientId, typingNow) => {
    const uploaded = files.length > 0 ? await uploadToTask(data?.taskId ?? '', files) : []
    return (await send.mutateAsync({ text, clientId, typing: typingNow, ...(uploaded.length > 0 ? { attachments: uploaded } : {}) })) as SendResult
  }, groupId ? `group:${groupId}` : undefined, me.data?.id)
  const viewport = useRef<HTMLDivElement>(null)
  const typing = useTyping(group.data?.group.taskId)
  const mention = useRef<MentionHandle>(null)
  const data = group.data?.group
  const anchor = useUnreadAnchor(`group:${groupId}`, data, group.dataUpdatedAt)
  const confirm = useConfirmRead(data?.taskId ?? null, [['group', groupId], groupsKey])

  const [older, setOlder] = useState<{ key: string; rows: GroupMessageView[] } | null>(null)
  const olderRows = useMemo(() => (older?.key === groupId ? older.rows : []), [older, groupId])
  const items = useMemo(() => {
    const seen = new Map<string, GroupMessageView>()
    for (const row of [...olderRows, ...(data?.messages ?? [])]) if (!seen.has(row.id)) seen.set(row.id, row)
    return [...seen.values()]
      .filter((row) => row.text.trim() !== '' || row.attachments.length > 0 || (row.reactions?.length ?? 0) > 0)
      .sort((a, b) => a.seq - b.seq)
  }, [olderRows, data?.messages])

  const visiblePending = pending.items.filter((item) => !items.some((message) => message.clientId === item.clientId))
  useEffect(() => {
    pending.reconcile(items.filter((message) => message.mine && message.role === 'user'))
  }, [items, pending])
  useEffect(() => {
    pending.markRead(items.filter((message) => message.mine && message.read && message.clientId).map((message) => message.clientId!))
  }, [items, pending])
  const newest = items.at(-1)?.seq ?? 0
  // The one owner of this list's position; see `useKeepPlace`.
  const place = useKeepPlace({ viewport, placeKey: `group:${groupId}`, rowAttr: 'data-seq', tail: String(newest), tailValue: items.filter((message) => !message.mine).length })
  const lastPendingCount = useRef({ count: 0, state: '' })
  const pendingState = pending.items.map((item) => `${item.clientId}:${item.status}`).join('|')
  useLayoutEffect(() => {
    const grew = pending.items.length > lastPendingCount.current.count
    const changed = pendingState !== lastPendingCount.current.state
    lastPendingCount.current = { count: pending.items.length, state: pendingState }
    if ((!grew && !changed) || (!grew && !place.following())) return
    place.toLatest()
  }, [pending.items.length, pendingState])

  const loadAnchor = useCallback(async () => {
    const wanted = anchor.firstUnreadId
    let before = anchor.firstUnreadSeq === null ? undefined : anchor.firstUnreadSeq + 1
    let rows = items
    for (let page = 0; page < 200; page += 1) {
      if (wanted && rows.some((row) => row.id === wanted)) return
      if (before === undefined && rows.length > 0) before = rows[0]!.seq
      if (before === undefined) break
      const olderPage = await api<{ messages: GroupMessageView[] }>(`/api/groups/${encodeURIComponent(groupId)}/messages`, {
        query: { before, limit: 100 },
      })
      if (olderPage.messages.length === 0) break
      setOlder((current) => ({ key: groupId, rows: [...olderPage.messages, ...(current?.key === groupId ? current.rows : [])] }))
      rows = [...olderPage.messages, ...rows]
      before = olderPage.messages[0]!.seq
    }
    if (wanted && !rows.some((row) => row.id === wanted)) throw new Error('未读消息没加载出来')
  }, [anchor.firstUnreadId, anchor.firstUnreadSeq, groupId, items])
  const loadMention = useCallback(async (id: string): Promise<void> => {
    let before = items[0]?.seq
    let rows = items
    for (let page = 0; !rows.some((row) => row.id === id) && before !== undefined && page < 200; page += 1) {
      const olderPage = await api<{ messages: GroupMessageView[] }>(`/api/groups/${encodeURIComponent(groupId)}/messages`, { query: { before, limit: 100 } })
      if (olderPage.messages.length === 0) break
      setOlder((current) => ({ key: groupId, rows: [...olderPage.messages, ...(current?.key === groupId ? current.rows : [])] }))
      rows = [...olderPage.messages, ...rows]
      before = olderPage.messages[0]!.seq
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    if (!rows.some((row) => row.id === id)) throw new Error('@ 消息没加载出来')
  }, [groupId, items])
  const jump = useUnreadJump({ count: anchor.unread, anchorId: anchor.firstUnreadId, viewport, loadAnchor, onJump: place.stopFollowing })
  // Keep the frozen divider alive even when new lines push it out of the window.
  useEffect(() => {
    const wanted = anchor.firstUnreadId
    if (!wanted || !data || items.some((row) => row.id === wanted)) return
    void loadAnchor().catch(() => undefined)
  }, [anchor.firstUnreadId, data, items, loadAnchor])
  const readingSeq = items.at(-1)?.seq ?? 0
  // The anchor only trusts a fetch from this visit; a cached value still tells
  // the water where unread starts, so a quick return does not look all-read.
  const firstUnread = anchor.firstUnreadSeq ?? data?.firstUnreadSeq ?? null
  const meId = me.data?.id
  const mentionIds = useMemo(() => items.filter((message) => firstUnread !== null && meId !== undefined && message.seq >= firstUnread && !message.mine && message.mentions.some((mention) => mention.token === `user:${meId}` || mention.token === `lulu:${meId}`)).map((message) => message.id), [data?.readSeq, firstUnread, items, meId])
  const mentionJump = useMentionJump({ ids: mentionIds, viewport, load: loadMention, resetKey: groupId, onJump: place.stopFollowing })

  const frame = (title: string, body: string) => (
    <RailShell>
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title={title} />
        <p className="grid flex-1 place-items-center px-4 text-center text-sm text-muted-foreground">{body}</p>
      </div>
    </RailShell>
  )
  if (group.isPending) return frame('群聊', '打开群聊中')
  if (!data) return frame('群聊', '群打不开，可能已经解散')

  const joined = group.data!.group.joined
  const joinedMembers = data.members.filter((member) => member.joined)
  const lulus: MentionOption[] = joinedMembers.map((member) => ({ token: `lulu:${member.userId}`, label: member.agentName, image: member.image, agent: true, mine: member.me }))
  const options: MentionOption[] = [
    ...lulus.filter((option) => option.mine),
    ...joinedMembers.map((member) => ({ token: `user:${member.userId}`, label: member.name, image: member.image, agent: false })),
    ...lulus.filter((option) => !option.mine),
  ]


  const checkLimits = ({ text: value }: ComposerPayload): boolean => {
    if (value.length > MAX_CHARS) {
      toast.error(`一条最多 ${MAX_CHARS} 字`)
      return false
    }
    if (mentionedIds(value, data).length > MAX_MENTIONS) {
      toast.error(`一次最多叫 ${MAX_MENTIONS} 只噜噜`)
      return false
    }
    return true
  }
  const submit = async ({ text: value, files }: ComposerPayload): Promise<void> => {
    await pending.submit(value, files, typing.recent())
  }

  return (
    <RailShell>
      <div className="relative flex h-full min-h-0 flex-col">
        <FloatingBar below={data.statusNotes && data.statusNotes.length > 0 ? <div className="px-3 pb-1"><StatusStrip notes={data.statusNotes} /></div> : undefined}>
          <BackButton />
          <button type="button" data-bar-title className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left" onClick={() => navigate(`/group/${groupId}/settings`)}>
            <GroupMosaic images={data.members.filter((member) => member.joined).map((member) => member.image).filter((image): image is string => image !== null)} name={data.name} className="size-9" />
            <span className="min-w-0">
              <span className={cn(BAR_TITLE, 'block')}>{data.name}</span>
              <span className={BAR_SUBTITLE}>
                {`${data.members.filter((member) => member.joined).length} 人${data.muted ? ' · 噜噜已暂停' : ''}${data.trusted ? ' · 已信任' : ''}`}
              </span>
            </span>
          </button>
          {joined && (
            <button
              type="button"
              className={BAR_BUTTON}
              onClick={() => mute.mutate(!data.muted)}
              aria-label={data.muted ? '恢复群内噜噜，让他们继续回复' : '暂停群内噜噜，暂停后他们不再回复'}
              title={data.muted ? '恢复群内噜噜，让他们继续回复' : '暂停群内噜噜，暂停后他们不再回复'}
            >
              {data.muted ? <ResumeLulus /> : <PauseLulus />}
            </button>
          )}
          <button type="button" className={BAR_BUTTON} onClick={() => navigate(`/group/${groupId}/settings`)} aria-label="群设置">
            <Settings />
          </button>
        </FloatingBar>

        {!joined && (
          <div className="m-4 mt-[calc(var(--top,var(--bar))+1rem)] space-y-3 rounded-xl border p-4 text-sm">
            <p>
              <span className="font-medium">{data.name}</span> 有人拉你进群，{data.members.filter((member) => member.joined).length} 人在里面。
            </p>
            <p className="text-xs text-muted-foreground">进群后 @ 某人的噜噜，TA 的噜噜才会回复。</p>
            <Button disabled={join.isPending} onClick={() => join.mutate(undefined, { onError: (failure) => toast.error(failure instanceof Error ? failure.message : '进不去') })}>
              加入
            </Button>
          </div>
        )}

        {joined && (
          <>
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="relative min-h-0 flex-1">
              {/* Floats over the list: taking room above it would push every line down as it comes and goes. */}
              {(mentionJump.visible || jump.visible) && (
                <div data-unread-float className={cn('float-top pointer-events-none absolute inset-x-0 top-0 z-[15] mx-auto flex w-full max-w-2xl justify-end px-page md:px-6', TOP_ROOM)}>
                  <div className="pointer-events-auto">{mentionJump.visible ? <MentionCapsule loading={mentionJump.loading} onReveal={() => void mentionJump.reveal()} /> : <UnreadCapsule count={jump.count} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} />}</div>
                </div>
              )}
              <div ref={viewport} data-group-thread className={cn('scrollbar-thin h-full overflow-x-hidden overflow-y-auto px-page pb-3 [overflow-anchor:none]', TOP_ROOM)}>
                <ReadWater viewport={viewport} firstUnreadSeq={firstUnread} ready={!!data} maxSeq={readingSeq} resetKey={groupId} enabled={!!data} onSeen={confirm}>
                <div className="mx-auto flex max-w-2xl flex-col gap-3">
                  {items.length === 0 && pending.items.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">群里还很安静。</p>}
                  {items.map((message, index) => (
                    <Fragment key={message.id}>
                      {dayOf(message.createdAt) !== '' && dayOf(message.createdAt) !== dayOf(items[index - 1]?.createdAt) && <DayDivider at={message.createdAt} />}
                      {jump.marked && message.id === anchor.firstUnreadId && <UnreadDivider />}
                      {mentionJump.marked === message.id && <MentionLine id={message.id} />}
                      <Message message={message} group={data} taskId={data.taskId} {...(message.id === anchor.firstUnreadId ? { anchor: message.id } : {})} {...(mentionIds.includes(message.id) ? { mentionAnchor: message.id } : {})} />
                    </Fragment>
                  ))}
                  {visiblePending.map((item) => {
                    const images = isImageOnly(item.text, [...item.attachments.map((one) => one.name), ...item.files.map((one) => one.name)])
                    return (
                    <div key={item.clientId} data-pending={item.status} className="flex justify-end">
                      <div className="max-w-[80%] min-w-0 text-right">
                        {images ? (
                          <PendingFiles
                            items={item.attachments}
                            files={item.files}
                            status={item.status}
                            {...(item.error ? { error: item.error } : {})}
                            onRetry={() => void pending.retry(item.clientId).catch(() => undefined)}
                            onDelete={() => pending.remove(item.clientId)}
                            bare
                          />
                        ) : (
                          <>
                            <div className="flex items-center justify-end gap-1.5">
                              {item.status === 'failed' && (
                                <SendState status="failed" {...(item.error ? { error: item.error } : {})} onRetry={() => void pending.retry(item.clientId).catch(() => undefined)} onDelete={() => pending.remove(item.clientId)} />
                              )}
                              <Bubble copy={item.text} {...(item.status === 'failed' ? {} : { delivery: item.status })} className={cn(BUBBLE_MINE, 'inline-block max-w-full text-left whitespace-pre-wrap')}>
                                <FoldLong>{item.text}</FoldLong>
                              </Bubble>
                            </div>
                            <SentFileTiles files={item.files} status={item.status} className="mt-1 justify-end-safe" />
                          </>
                        )}
                      </div>
                    </div>
                  )})}
                  {data.typing.map((name) => (
                    <p key={name} className="pl-9 text-xs text-muted-foreground">
                      {name} 正在输入<span className="animate-pulse">…</span>
                    </p>
                  ))}
                </div>
                </ReadWater>
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-background to-transparent" />
              </div>
            </div>

            <Docked className={cn(dock({ alone: true, keyboard }), 'relative pt-1 md:px-6 md:pb-4')}>
              {place.newCount > 0 && (
                <div className="pointer-events-none absolute -top-11 left-1/2 z-10 -translate-x-1/2">
                  <NewMessagesCapsule count={place.newCount} onLatest={() => place.toLatest()} />
                </div>
              )}
              <ChatComposer
                className="mx-auto max-w-2xl"
                value={text}
                onChange={setText}
                onSubmit={submit}
                beforeSubmit={checkLimits}
                draftKey={`group:${groupId}`}
                scene="group_chat"
                sendTrack="group.send"
                placeholder={GROUP_HINTS[groupPhase(data.muted)]}
                onTyping={typing}
                attachments={{ maxFiles: 10 }}
                mention={mention}
                renderInput={(input) => (
                  <MentionInput handle={mention} value={text} onChange={input.onChange} onSubmit={input.onSubmit} options={options} placeholder={input.placeholder} />
                )}
              />
            </Docked>
          </>
        )}
      </div>
    </RailShell>
  )
}
