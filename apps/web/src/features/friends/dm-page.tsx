import { ArrowLeft, Paperclip, Send, Sparkles, UserRound } from '@/components/icons'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import { AgentAvatar } from '@/features/agents/avatar'
import { useTyping } from '@/hooks/use-typing'
import { RailShell } from '@/features/agents/rail-shell'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { agentLabel, type DmMessageView, type DmView } from '@cellar/shared'
import { formatRelative } from '@/lib/format'
import { useNow } from '@/hooks/use-now'
import { uploadToTask, useUnreadBoundary, type UnreadBoundary } from '@/features/tasks/queries'
import { usePendingSends } from '@/lib/pending-send'
import { describeError } from '@/lib/errors'
import { api } from '@/lib/api'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import { cn } from '@/lib/utils'

import { useAskHuman, useDm, useDraft, useHandback, useMarkIntroSeen, useSendDm } from './data'

export function DmPage() {
  const { taskId = '' } = useParams()
  const navigate = useNavigate()
  const boundary = useUnreadBoundary<UnreadBoundary>(`dm:${taskId}`, async () => (await api<{ dm: DmView }>(`/api/dms/${encodeURIComponent(taskId)}?peek=1`)).dm)
  const dm = useDm(taskId, boundary?.readAt ?? null, boundary !== null)
  const send = useSendDm(taskId)
  const typing = useTyping(taskId)
  const draft = useDraft(taskId)
  const handback = useHandback(taskId)
  const askHuman = useAskHuman(taskId)
  const intro = useMarkIntroSeen(taskId)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const pending = usePendingSends(async (text, files, clientId, typingNow) => {
    const uploaded = files.length > 0 ? await uploadToTask(taskId, files) : []
    await send.mutateAsync({ text, clientId, typing: typingNow, ...(uploaded.length > 0 ? { attachments: uploaded } : {}) })
  }, taskId ? `dm:${taskId}` : undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const data = dm.data?.dm
  const [older, setOlder] = useState<DmMessageView[]>([])
  const now = useNow(true, 1_000)
  const takeover = (data?.takeoverUntil ?? 0) > now
  const peerTakeover = data?.peerTakeover === true
  const humanAsked = (data?.humanAsked === true) && !peerTakeover


  const items = useMemo(() => {
    const seen = new Map<string, DmMessageView>()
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
      const olderPage = await api<{ messages: DmMessageView[] }>(`/api/dms/${encodeURIComponent(taskId)}/messages`, {
        query: { before: oldest, limit: 100 },
      })
      if (olderPage.messages.length === 0) break
      setOlder((current) => [...olderPage.messages, ...current])
      rows = [...olderPage.messages, ...rows]
    }
    throw new Error('未读消息没加载出来')
  }, [anchorId, items, taskId])
  const jump = useUnreadJump({ count: boundary?.unread ?? 0, anchorId, viewport, loadAnchor })
  useEffect(() => {
    if (data && !data.introSeen) intro.mutate()
    // Only the first load matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.introSeen])

  useLayoutEffect(() => {
    const node = viewport.current
    if (node) node.scrollTop = node.scrollHeight
  }, [data?.messages.length, data?.typing])

  useLayoutEffect(() => {
    const node = viewport.current
    if (node) node.scrollTop = node.scrollHeight
  }, [pending.items.length])

  const submit = async (): Promise<void> => {
    const value = text.trim()
    if (value === '' || sending) return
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

  const ask = (): void => {
    askHuman.mutate(undefined, {
      onSuccess: () => toast.success('已经喊本人了，噜噜会停下'),
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '喊不到本人'),
    })
  }

  const assist = (): void => {
    draft.mutate(undefined, {
      onSuccess: (result) => setText(result.text),
      onError: (failure) => toast.error(failure instanceof Error ? failure.message : '没拟出来，再试一次'),
    })
  }

  if (dm.isPending) {
    return (
      <RailShell active="chat">
        <p className="grid h-full place-items-center text-sm text-muted-foreground">打开私聊中</p>
      </RailShell>
    )
  }
  if (!data) {
    return (
      <RailShell active="chat">
        <p className="grid h-full place-items-center text-sm text-muted-foreground">私聊打不开，可能已经不是好友</p>
      </RailShell>
    )
  }

  return (
    <RailShell active="chat">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2">
          <Button variant="ghost" size="icon" className="size-8 md:hidden" onClick={() => navigate('/contacts')} aria-label="回通讯录">
            <ArrowLeft />
          </Button>
          <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => navigate('/contacts')}>
            <AgentAvatar src={data.peer.image} name={data.peer.name} className="size-9" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{data.peer.name}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {data.typing && data.typingName ? `${data.typingName} 正在输入…` : peerTakeover ? `${data.peer.name} 本人在回` : humanAsked ? `${data.peer.name} 本人会来回复` : takeover ? '你在亲自回复，你的噜噜先不回' : `${agentLabel(data.peer.name)} 在接待`}
              </span>
            </span>
          </button>
          {data.mayAskHuman && !humanAsked && !peerTakeover && (
            <Button variant="outline" size="sm" className="gap-1" onClick={ask} disabled={askHuman.isPending}>
              <UserRound /> 停下{data.peer.name}
            </Button>
          )}
        </header>

        {!data.introSeen && (
          <p className="shrink-0 border-b bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
            现在是{data.peer.name}的噜噜在接待。
          </p>
        )}
        {takeover && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-warn/8 px-3 py-1.5 text-xs dark:border-warn/25 dark:bg-warn/12">
            <span>你在亲自回复 · 你的噜噜这 30 分钟不回</span>
            <Button variant="outline" size="sm" className="h-7 rounded-full px-2.5 text-xs" onClick={() => handback.mutate()}>
              交回给噜噜
            </Button>
          </div>
        )}

        <div className="relative min-h-0 flex-1">
          {jump.visible && (
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 mx-auto flex w-full max-w-2xl justify-end bg-gradient-to-b from-background via-background/90 to-transparent px-3 pt-2 pb-3 md:px-6">
              <UnreadCapsule count={boundary?.unread ?? 0} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} />
            </div>
          )}
          <div ref={viewport} data-dm-thread className="scrollbar-thin h-full overflow-y-auto px-3 pt-11 pb-3">
            <div className="mx-auto flex max-w-2xl flex-col gap-3">
              {items.length === 0 && pending.items.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">打个招呼吧</p>}
              {items.map((message) => (
                <Fragment key={message.id}>
                  {jump.marked && message.id === anchorId && <UnreadDivider />}
                  <div data-unread-anchor={message.id === anchorId ? message.id : undefined} className={cn('scroll-mt-14 flex items-start gap-2', message.mine && 'flex-row-reverse')}>
                    {!message.mine && <AgentAvatar src={data.peer.image} name={data.peer.name} className="size-7" />}
                    <div className={cn('max-w-[78%]', message.mine && 'items-end text-right')}>
                      {message.agent && (
                        <p className="mb-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                          {message.agentName?.replace(/的噜噜$/, '')}
                          <span className="rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground">噜噜</span>
                        </p>
                      )}
                      <div className={cn('inline-block rounded-xl px-3.5 py-2 text-left text-sm whitespace-pre-wrap', message.mine ? 'rounded-br-[6px] bg-secondary' : 'rounded-bl-[6px] border bg-card')}>
                        {message.text}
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
                      <p className={cn('mt-0.5 text-[10px] text-muted-foreground', message.mine && 'text-right')}>{formatRelative(message.createdAt)}</p>
                    </div>
                  </div>
                </Fragment>
              ))}
              {pending.items.map((item) => (
                <div key={item.clientId} data-pending={item.status} className="flex flex-row-reverse items-start gap-2">
                  <div className="max-w-[78%] items-end text-right">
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
              {data.typing && (
                <p className="flex items-center gap-1 pl-9 text-xs text-muted-foreground">
                  {data.typingName ?? `${data.peer.name}的 Agent`} 正在输入<span className="animate-pulse">…</span>
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="shrink-0 px-3 pt-1 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {files.length > 0 && (
            <p className="mb-1 px-1 text-[11px] text-muted-foreground">
              {files.map((file) => file.name).join('、')} <button type="button" className="underline" onClick={() => setFiles([])}>去掉</button>
            </p>
          )}
          <div className="mx-auto max-w-2xl rounded-2xl border bg-card p-1.5 shadow-sm focus-within:border-ring/60">
            <Textarea
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                typing(event.target.value !== '')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void submit()
                }
              }}
              rows={1}
              maxLength={2_000}
              placeholder={peerTakeover ? '对方本人在回，直接发' : humanAsked ? '等对方本人来，也可以先说' : takeover ? '你在回复，直接发' : '发消息，对方的噜噜会先回'}
              className="max-h-28 min-h-9 resize-none border-0 bg-transparent px-2 py-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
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
              <span className="flex-1" />
              {takeover && (
                <Button variant="outline" size="icon" className="size-9 shrink-0 rounded-full md:size-8" onClick={assist} disabled={draft.isPending} title="让噜噜帮我拟一句" aria-label="让噜噜帮我拟一句">
                  <Sparkles />
                </Button>
              )}
              <Button size="icon" className="size-9 shrink-0 rounded-full md:size-8" data-track="dm.send" onClick={() => void submit()} disabled={sending || text.trim() === ''} aria-label="发送">
                <Send />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </RailShell>
  )
}
