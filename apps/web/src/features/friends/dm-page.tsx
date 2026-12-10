import { Paw, Settings, ShieldCheck, Sparkles, UserRound } from '@/components/icons'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import { AgentAvatar } from '@/features/agents/avatar'
import { ReactionBadges } from '@/features/chat/reaction-badges'
import { useTyping } from '@/hooks/use-typing'
import { useCacheVerified } from '@/lib/query-cache'
import { RailShell } from '@/features/agents/rail-shell'
import { BackButton, BAR_BUTTON, BAR_PILL, BAR_SUBTITLE, BAR_TITLE_TEXT, FloatingBar, PageHeader, TOP_MARGIN, TOP_ROOM } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { agentLabel, type DmMessageView, type DmView } from '@cellar/shared'
import { useConfirmRead, useUnreadAnchor } from '@/features/tasks/queries'
import { enqueueUploads, waitUploads } from '@/lib/upload-files'
import { usePendingSends, type SendResult } from '@/lib/pending-send'
import { Bubble, DayDivider, dayOf, BUBBLE_THEIRS, BUBBLE_MINE } from '@/features/chat/bubble'
import { noticeText } from '@/features/chat/notice'
import { FoldLong } from '@/features/agents/fold-long'
import { SendState } from '@/features/chat/send-state'
import { AttachmentChip } from '@/features/chat/attachment-chip'
import { ImageMessage, isImageOnly } from '@/features/chat/image-message'
import { PendingFiles } from '@/features/chat/pending-files'
import { StatusStrip } from '@/features/agents/safety'
import { useMe } from '@/features/auth/session'
import { describeError } from '@/lib/errors'
import { api } from '@/lib/api'
import { useKeepPlace } from '@/features/chat/keep-place'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import { ReadWater, WaterBubble, WaterRow } from '@/features/chat/read-water'
import { NewMessagesCapsule } from '@/features/chat/capsules'
import { cn } from '@/lib/utils'
import { ChatComposer, type ComposerPayload } from '@/features/chat/chat-composer'
import { dmPhase, type DmPhase } from '@/features/chat/composer-actions'
import { ComposerTool } from '@/features/chat/composer-bar'

import { dmsKey, useAskHuman, useDm, useDraft, useHandback, useMarkIntroSeen, useSendDm, useTrustFriend } from './data'
import { dock } from '@/features/shell/dock'
import { Docked } from '@/features/shell/docked'
import { useKeyboard } from '@/features/shell/screen'

const DM_HINTS: Record<DmPhase, string> = {
  agentReplying: '对方的噜噜刚在回，也可以直接发',
  peerReplying: '对方本人在回，直接发',
  humanAsked: '等对方本人来，也可以先说',
  takeover: '你在回复，直接发',
  idle: '发消息，对方的噜噜会先回',
}

/** Wall clock that only ticks when a takeover runs out, not every second. */
export function useDeadline(...deadlines: (number | undefined)[]): number {
  const [now, setNow] = useState(Date.now)
  const future = deadlines.filter((at): at is number => at !== undefined && at > Date.now())
  const next = future.length === 0 ? 0 : Math.min(...future)
  useEffect(() => {
    if (next === 0) return
    const timer = setTimeout(() => setNow(Date.now()), next - Date.now() + 20)
    return () => clearTimeout(timer)
  }, [next])
  return now
}

export function DmPage() {
  const { taskId = '' } = useParams()
  const keyboard = useKeyboard()
  const navigate = useNavigate()
  const dm = useDm(taskId)
  const send = useSendDm(taskId)
  const typing = useTyping(taskId)
  const draft = useDraft(taskId)
  const handback = useHandback(taskId)
  const askHuman = useAskHuman(taskId)
  const intro = useMarkIntroSeen(taskId)
  const [text, setText] = useState('')
  // A drafted line is for the chat it was asked in; the page stays mounted across chats.
  const [fill, setFill] = useState<{ taskId: string; text: string; seq: number } | null>(null)
  const chatNow = useRef(taskId)
  chatNow.current = taskId
  useEffect(() => setFill(null), [taskId])
  const me = useMe()
  const pending = usePendingSends(async (text, files, clientId, typingNow, row, ack, existing) => {
    const waiting = files.length === 0 && existing.length === 0 ? await waitUploads(me.data?.id ?? '', clientId) : existing
    const uploaded = files.length > 0 ? await enqueueUploads(me.data?.id ?? '', taskId, clientId, files, row) : waiting.map((one) => one.storedPath ?? '')
    if (uploaded.some((path) => !path)) throw new Error('有文件没传完')
    ack()
    return (await send.mutateAsync({ text, clientId, typing: typingNow, ...(uploaded.length > 0 ? { attachments: uploaded } : {}) })) as SendResult
  }, taskId ? `dm:${taskId}` : undefined, me.data?.id)
  const viewport = useRef<HTMLDivElement>(null)
  const data = dm.data?.dm
  const trust = useTrustFriend()
  const anchor = useUnreadAnchor(`dm:${taskId}`, data, dm.dataUpdatedAt)
  const confirm = useConfirmRead(data?.taskId ?? null, [['dm', taskId], dmsKey])
  const [older, setOlder] = useState<{ key: string; rows: DmMessageView[] } | null>(null)
  const [briefOpen, setBriefOpen] = useState(false)
  const [brief, setBrief] = useState('')
  const [notes, setNotes] = useState<{ memories: { id: string; text: string }[]; pinned: string[] } | null>(null)
  const olderRows = older?.key === taskId ? older.rows : []
  const now = useDeadline(data?.takeoverUntil, data?.peerTakeoverUntil)
  const takeover = (data?.takeoverUntil ?? 0) > now
  const peerTakeover = (data?.peerTakeoverUntil ?? 0) > now
  const humanAsked = (data?.humanAsked === true) && !peerTakeover
  // A person can take over while their Agent's line is still the last word.
  const lastAnswer = data?.messages.findLast((message) => message.role === 'assistant')
  const agentFirst = lastAnswer !== undefined

  const items = useMemo(() => {
    const seen = new Map<string, DmMessageView>()
    for (const row of [...olderRows, ...(data?.messages ?? [])]) if (!seen.has(row.id)) seen.set(row.id, row)
    return [...seen.values()].sort((a, b) => a.seq - b.seq)
  }, [olderRows, data?.messages])
  // Their Agent answered after my own line: saying "you are replying" alone
  // hides that the conversation moved on.
  const myLatest = items.findLast((message) => message.mine === true)?.seq ?? 0
  const answeredWhileMine = takeover && (data?.typing === true || items.some((message) => message.role === 'assistant' && message.mine !== true && message.seq > myLatest))

  const visiblePending = pending.items.filter((item) => !items.some((message) => message.clientId === item.clientId))
  useEffect(() => {
    pending.reconcile(items.filter((message) => message.mine && message.role === 'user'))
  }, [items, pending])
  useEffect(() => {
    pending.markRead(items.filter((message) => message.mine && message.read && message.clientId).map((message) => message.clientId!))
  }, [items, pending])
  const newest = items.at(-1)?.seq ?? 0
  const readingSeq = items.at(-1)?.seq ?? 0
  const firstUnread = anchor.firstUnreadSeq ?? data?.firstUnreadSeq ?? null
  // The one owner of this list's position; see `useKeepPlace`.
  const place = useKeepPlace({ viewport, placeKey: `dm:${taskId}`, rowAttr: 'data-seq', tail: String(newest), tailValue: items.filter((message) => !message.mine).length })

  const loadAnchor = useCallback(async () => {
    const wanted = anchor.firstUnreadId
    let before = anchor.firstUnreadSeq === null ? undefined : anchor.firstUnreadSeq + 1
    let rows = items
    for (let page = 0; page < 200; page += 1) {
      if (wanted && rows.some((row) => row.id === wanted)) return
      if (before === undefined && rows.length > 0) before = rows[0]!.seq
      if (before === undefined) break
      const olderPage = await api<{ messages: DmMessageView[] }>(`/api/dms/${encodeURIComponent(taskId)}/messages`, {
        query: { before, limit: 100 },
      })
      if (olderPage.messages.length === 0) break
      setOlder((current) => ({ key: taskId, rows: [...olderPage.messages, ...(current?.key === taskId ? current.rows : [])] }))
      rows = [...olderPage.messages, ...rows]
      before = olderPage.messages[0]!.seq
    }
    if (wanted && !rows.some((row) => row.id === wanted)) throw new Error('未读消息没加载出来')
  }, [anchor.firstUnreadId, anchor.firstUnreadSeq, items, taskId])
  const verified = useCacheVerified()
  const jump = useUnreadJump({ count: anchor.unread, anchorId: anchor.firstUnreadId, viewport, loadAnchor, onJump: place.stopFollowing })
  useEffect(() => {
    const wanted = anchor.firstUnreadId
    if (!wanted || !data || items.some((row) => row.id === wanted)) return
    void loadAnchor().catch(() => undefined)
  }, [anchor.firstUnreadId, data, items, loadAnchor])
  useEffect(() => {
    if (verified && data && !data.introSeen) intro.mutate()
    // Only the first load matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.introSeen, verified])

  const lastPendingCount = useRef({ count: 0, state: '' })
  const pendingState = pending.items.map((item) => `${item.clientId}:${item.status}`).join('|')
  useLayoutEffect(() => {
    const grew = pending.items.length > lastPendingCount.current.count
    const changed = pendingState !== lastPendingCount.current.state
    lastPendingCount.current = { count: pending.items.length, state: pendingState }
    if ((!grew && !changed) || (!grew && !place.following())) return
    place.toLatest()
  }, [pending.items.length, pendingState])

  const submit = async ({ text: value, files }: ComposerPayload): Promise<void> => {
    await pending.submit(value, files, typing.recent())
  }

  const ask = (): void => {
    askHuman.mutate(undefined, {
      onSuccess: () => toast.success('已经喊本人了，噜噜会停下'),
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '喊不到本人'),
    })
  }

  const assist = (): void => {
    const asked = taskId
    draft.mutate(undefined, {
      onSuccess: (result) => {
        // A line that arrives after leaving this chat is not for the one on screen.
        if (chatNow.current === asked) setFill((previous) => ({ taskId: asked, text: result.text, seq: (previous?.seq ?? 0) + 1 }))
      },
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '没拟出来，再试一次'),
    })
  }

  const frame = (title: string, body: string) => (
    <RailShell>
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title={title} />
        <p className="grid flex-1 place-items-center px-4 text-center text-sm text-muted-foreground">{body}</p>
      </div>
    </RailShell>
  )
  if (dm.isPending) return frame('私聊', '打开私聊中')
  if (!data) return frame('私聊', '私聊打不开，可能已经不是好友')

  return (
    <RailShell>
      <div className="relative flex h-full min-h-0 flex-col">
        <FloatingBar
          below={
            <>
              {!data.introSeen && (
                <p className="bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
                  现在是{data.peer.name}的噜噜在接待。
                </p>
              )}
              {dm.data?.dm.statusNotes && dm.data.dm.statusNotes.length > 0 && <div className="px-3 pb-1"><StatusStrip notes={dm.data.dm.statusNotes} /></div>}
              {takeover && (
                <div className="flex items-center justify-between gap-2 bg-warn/8 px-3 py-1.5 text-xs dark:bg-warn/12">
                  <span>{answeredWhileMine ? `${agentLabel(data.peer.name)} 回了 · 你的噜噜这 30 分钟不回` : '你在亲自回复 · 你的噜噜这 30 分钟不回'}</span>
                  <Button variant="outline" size="sm" className="tap relative h-7 rounded-full px-2.5 text-xs" onClick={() => handback.mutate()}>
                    交回给噜噜
                  </Button>
                </div>
              )}
            </>
          }
        >
          <BackButton />
          <button type="button" data-bar-title className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left" onClick={() => navigate('/contacts')}>
            <AgentAvatar src={data.peer.image} name={data.peer.name} className="size-9" />
            <span className="min-w-0">
              <span className={cn(BAR_TITLE_TEXT, 'flex items-center gap-1')}><span className="truncate">{data.peer.name}</span>{data.trusted && <ShieldCheck className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="已信任" />}</span>
              <span className={BAR_SUBTITLE}>
                {data.typing && data.typingName ? `${data.typingName} 正在输入…` : peerTakeover ? (agentFirst ? `${agentLabel(data.peer.name)}先回，${data.peer.name}也能接手` : `${data.peer.name} 本人在回`) : humanAsked ? `${data.peer.name} 本人会来回复` : takeover ? (answeredWhileMine ? `${agentLabel(data.peer.name)}回了，你也可以接着说` : '你在亲自回复，你的噜噜先不回') : `${agentLabel(data.peer.name)}在接待`}
              </span>
            </span>
          </button>
          {/* The end of the bar never shrinks and gets the 44 px touch targets; only the title gives way. */}
          <div className="bar-end ml-auto flex shrink-0 items-center gap-1 pr-1.5 md:pr-0">
            <button type="button" className={BAR_BUTTON} aria-label="私聊设置" onClick={() => { setBriefOpen(true); void (async () => { setNotes(await api(`/api/tasks/${taskId}/notes`)); setBrief((await api<{ text: string }>(`/api/tasks/${taskId}/brief`)).text) })() }}>
              <Settings />
            </button>
            {data.mayAskHuman && !humanAsked && !peerTakeover && (
              <Button variant="outline" size="sm" className={BAR_PILL} onClick={ask} disabled={askHuman.isPending}>
                <UserRound /> 找本人聊
              </Button>
            )}
          </div>
        </FloatingBar>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
          {/* Floats over the list: taking room above it would push every line down as it comes and goes. */}
          {jump.visible && (
            <div data-unread-float className={cn('float-top pointer-events-none absolute inset-x-0 top-0 z-[15] mx-auto flex w-full max-w-2xl justify-end px-page md:px-6', TOP_ROOM)}>
              <div className="pointer-events-auto"><UnreadCapsule count={jump.count} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} /></div>
            </div>
          )}
          <div ref={viewport} data-dm-thread className={cn('scrollbar-thin h-full overflow-x-hidden overflow-y-auto px-page pb-3 [overflow-anchor:none]', TOP_ROOM)}>
            <ReadWater viewport={viewport} firstUnreadSeq={firstUnread} ready={!!data} maxSeq={readingSeq} resetKey={taskId} enabled={!!data} onSeen={confirm}>
            <div className="mx-auto flex max-w-2xl flex-col gap-3">
              {items.length === 0 && pending.items.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">打个招呼吧</p>}
              {items.map((message, index) => (
                <Fragment key={message.id}>
                  {dayOf(message.createdAt) !== '' && dayOf(message.createdAt) !== dayOf(items[index - 1]?.createdAt) && <DayDivider at={message.createdAt} />}
                  {jump.marked && message.id === anchor.firstUnreadId && <UnreadDivider />}
                  {message.notice && !message.agent ? (
                    <div data-role="system" data-notice={message.notice} data-seq={message.seq} data-unread-anchor={message.id === anchor.firstUnreadId ? message.id : undefined} className={cn(TOP_MARGIN, 'px-4 py-0.5 text-center text-[11px] text-muted-foreground')}>
                      {noticeText(message.notice, message.noticeArg, message.text)}
                      {message.notice === 'safety_unavailable' && message.noticeArg && (
                        <details className="ml-1 inline align-baseline"><summary className="inline cursor-pointer">详情</summary><span className="ml-1">{message.noticeArg}</span></details>
                      )}
                    </div>
                  ) : (
                  <div data-seq={message.seq} data-unread-anchor={message.id === anchor.firstUnreadId ? message.id : undefined} className={cn(TOP_MARGIN, 'flex items-start gap-2', message.mine && 'flex-row-reverse')}>
                    {!message.mine && <AgentAvatar src={data.peer.image} name={data.peer.name} className="size-7" />}
                    <div className={cn('max-w-[78%] min-w-0', message.mine && 'items-end text-right')}>
                      {message.agent && (
                        <p className={cn('mb-0.5 flex items-center gap-1 text-[11px] text-muted-foreground', message.mine && 'justify-end')}>
                          <Paw className="size-3 shrink-0 text-icon-lulu" aria-label="噜噜" />
                          {message.agentName}
                        </p>
                      )}
                      {isImageOnly(message.text, message.attachments) ? (
                        <div className={cn(message.mine && 'flex justify-end')}>
                          {message.mine ? (
                            <ImageMessage taskId={taskId} paths={message.attachments} at={message.createdAt} delivery={message.read ? 'read' : 'delivered'} />
                          ) : (
                            <WaterRow waterKey={message.id} seq={message.seq} hue={message.agent ? 'lulu' : 'person'}><ImageMessage taskId={taskId} paths={message.attachments} at={message.createdAt} /></WaterRow>
                          )}
                        </div>
                      ) : (
                        <>
                          <WaterBubble
                            waterKey={message.id}
                            seq={message.mine ? undefined : message.seq}
                            hue={message.agent ? 'lulu' : 'person'}
                            at={message.createdAt}
                            copy={message.notice ? noticeText(message.notice, message.noticeArg, message.text) : message.text}
                            {...(message.mine ? { delivery: message.read ? ('read' as const) : ('delivered' as const) } : {})}
                            className={cn(message.mine ? BUBBLE_MINE : BUBBLE_THEIRS, 'inline-block max-w-full text-left whitespace-pre-wrap')}
                          >
                            <FoldLong>{message.notice ? noticeText(message.notice, message.noticeArg, message.text) : message.text}</FoldLong>
                          </WaterBubble>
                          {message.attachments.length > 0 && (
                            <div className={cn('mt-1 flex flex-wrap gap-1', message.mine && 'justify-end')}>
                              {message.attachments.map((file) => <AttachmentChip key={file} taskId={taskId} path={file} />)}
                            </div>
                          )}
                        </>
                      )}
                      {(message.reactions?.length ?? 0) > 0 && <ReactionBadges reactions={message.reactions ?? []} align={message.mine ? 'end' : 'start'} className="mt-1" />}
                    </div>
                  </div>
                  )}
                </Fragment>
              ))}
              {visiblePending.map((item) => {
                const images = isImageOnly(item.text, [...item.attachments.map((one) => one.name), ...item.files.map((one) => one.name)])
                return (
                <div key={item.clientId} data-pending={item.status} className="flex flex-row-reverse items-start gap-2">
                  <div className="max-w-[78%] min-w-0 items-end text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {item.status === 'failed' && !images && (
                        <SendState status="failed" {...(item.error ? { error: item.error } : {})} onRetry={() => void pending.retry(item.clientId).catch(() => undefined)} onDelete={() => pending.remove(item.clientId)} />
                      )}
                      {images ? (
                        <PendingFiles items={item.attachments} files={item.files} status={item.status} {...(item.error ? { error: item.error } : {})} bare onRetry={() => void pending.retry(item.clientId).catch(() => undefined)} onDelete={() => pending.remove(item.clientId)} />
                      ) : (
                        <Bubble copy={item.text} {...(item.status === 'failed' ? {} : { delivery: item.status })} className={cn(BUBBLE_MINE, 'inline-block max-w-full text-left whitespace-pre-wrap')}>
                          <FoldLong>{item.text}</FoldLong>
                          <PendingFiles items={item.attachments} />
                        </Bubble>
                      )}
                    </div>
                  </div>
                </div>
              )})}
              {data.typing && (
                <p className="flex items-center gap-1 pl-9 text-xs text-muted-foreground">
                  {data.typingName ?? `${data.peer.name}的噜噜`} 正在输入<span className="animate-pulse">…</span>
                </p>
              )}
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
            draftKey={`dm:${taskId}`}
            scene="dm"
            sendTrack="dm.send"
            label="发私聊消息"
            maxLength={2_000}
            placeholder={DM_HINTS[dmPhase({ peerTakeover, agentFirst, humanAsked, takeover })]}
            onTyping={typing}
            fill={fill?.taskId === taskId ? fill : null}
            attachments={{ maxFiles: 10 }}
            rows={
              takeover && (
                <div className="flex">
                  <ComposerTool onClick={assist} disabled={draft.isPending} aria-label="让噜噜帮我拟一句">
                    <Sparkles /> 拟一句
                  </ComposerTool>
                </div>
              )
            }
          />
        </Docked>
      </div>
      <Dialog open={briefOpen} onOpenChange={setBriefOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>我的噜噜在这里怎么聊</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">只影响你的噜噜，对方看不到。</p>
          <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
            <span className="flex items-center gap-2 text-sm">
              <ShieldCheck className={data.trusted ? 'size-4 text-emerald-600 dark:text-emerald-400' : 'size-4 text-muted-foreground'} />
              信任这个好友
            </span>
            <Switch checked={data.trusted} disabled={trust.isPending} onCheckedChange={(checked) => trust.mutate({ userId: data.peer.userId, trusted: checked })} aria-label="信任这个好友" />
          </div>
          <textarea className="w-full rounded-md border bg-transparent p-2 text-xs" rows={3} maxLength={1000} value={brief} placeholder="只聊家里的装修。" onChange={(event) => setBrief(event.target.value)} onBlur={() => void api(`/api/tasks/${taskId}/brief`, { method: 'PUT', body: { text: brief } })} />
          <div className="max-h-48 space-y-1.5 overflow-y-auto">
            {notes?.pinned.map((id) => {
              const row = notes.memories.find((one) => one.id === id)
              return row ? <div key={id} className="flex items-start gap-2 text-xs"><span className="min-w-0 flex-1">{row.text}</span><button type="button" className="shrink-0 text-muted-foreground" onClick={() => void api(`/api/tasks/${taskId}/notes/${id}`, { method: 'DELETE' }).then(async () => setNotes(await api(`/api/tasks/${taskId}/notes`)))}>取下</button></div> : null
            })}
            {notes?.memories.filter((row) => !notes.pinned.includes(row.id)).slice(0, 20).map((row) => (
              <button key={row.id} type="button" className="block w-full truncate text-left text-xs text-muted-foreground" onClick={() => void api(`/api/tasks/${taskId}/notes/${row.id}`, { method: 'PUT' }).then(async () => setNotes(await api(`/api/tasks/${taskId}/notes`)))}>＋ {row.text}</button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </RailShell>
  )
}
