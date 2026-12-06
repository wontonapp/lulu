import { ArrowDown, ArrowLeft, ChevronDown, MessageSquarePlus, Paperclip, Plus, Send, Square, X } from '@/components/icons'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { AskDock } from '@/features/chat/ask-dock'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { describeError } from '@/lib/errors'
import { usePendingSends } from '@/lib/pending-send'
import { formatBytes } from '@/lib/format'
import { useIsMobile } from '@/hooks/use-media'
import { useNow } from '@/hooks/use-now'
import { cn } from '@/lib/utils'

import { AgentStage } from './avatar'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import type { OpenedFile } from './file-panel'
import { formatDuration, formatRelative } from '@/lib/format'

import { liveStatus, sideChatName, type ActivityTarget, type AgentClip, type AgentState, type Ask, type PageRef, type Round, type SideChat, type ToolCategory } from './model'
import { RoundBlock } from './round'

export interface ConversationProps {
  name: string
  portrait: string | null
  framed?: boolean
  portraitSmall?: string | null
  state: AgentState
  tool?: ToolCategory | null
  liveStep?: string | null
  background?: string | null
  quotaText?: string | null
  target?: ActivityTarget | null
  startedAt?: string | null
  clip: AgentClip | null
  clipMode?: 'loop' | 'once'
  onClipEnd?: () => void
  rounds: Round[]
  /** The round the pet is working on right now. */
  liveRoundId: string | null
  /** The Agent picked up the latest message and has not started answering. */
  seen?: string | null
  onTyping?: (hasText: boolean) => void
  running: boolean
  ask: Ask | null
  sideChats: SideChat[]
  sideChatId?: string | null
  onOpenStatus?: () => void
  statusPanel?: ReactNode
  onOpenPage: (page: PageRef) => void
  onOpenFile?: (file: OpenedFile) => void
  onAnswer: (text: string) => Promise<void>
  onNewSideChat?: () => Promise<void>
  onStop: () => void
  onRetry?: (round: Round) => void
  onSend: (text: string, files: File[], clientId: string) => Promise<void>
  empty?: React.ReactNode
  /** The task share dialog sits with the other header actions. */
  share?: ReactNode
  pet?: { name: string; portrait: string | null } | null
  /** A tap plays the signature clip once. */
  onTap?: () => void
  clipToken?: number
  taskId?: string | null
  /** Messages from someone else since this visit started. */
  unread?: number
  /** The first unread round; the jump scrolls to its marker. */
  firstUnreadRoundId?: string | null
  /** Pull older history until the first unread round is rendered. */
  onLoadUnread?: () => Promise<void>
}

const MOBILE_ASK_H = 'h-9'
const AVATAR_SIZE = 96

const NO_UNREAD_PAGE = async (): Promise<void> => {
  throw new Error('未读消息没加载出来')
}

export function Conversation({
  name,
  portrait,
  framed,
  portraitSmall,
  state,
  tool = null,
  liveStep = null,
  background = null,
  quotaText = null,
  target = null,
  startedAt = null,
  clip,
  clipMode = 'loop',
  onClipEnd,
  rounds,
  liveRoundId,
  seen = null,
  onTyping,
  running,
  ask,
  sideChats,
  sideChatId,
  onOpenStatus,
  statusPanel,
  onOpenPage,
  onOpenFile,
  onAnswer,
  onNewSideChat,
  onStop,
  onRetry,
  onSend,
  empty,
  share,
  pet,
  onTap,
  clipToken,
  taskId,
  unread = 0,
  firstUnreadRoundId = null,
  onLoadUnread,
}: ConversationProps) {
  const mobile = useIsMobile()
  const [search] = useSearchParams()
  const avatarSize = Number(search.get('avatar')) || AVATAR_SIZE
  const viewport = useRef<HTMLDivElement>(null)
  const [short, setShort] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [hasNew, setHasNew] = useState(false)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const atBottom = useRef(true)
  const fileInput = useRef<HTMLInputElement>(null)
  const jump = useUnreadJump({ count: unread, anchorId: firstUnreadRoundId, viewport, loadAnchor: onLoadUnread ?? NO_UNREAD_PAGE })

  const now = useNow(running, 1000)
  const elapsed = running && startedAt ? Math.max(0, now - Date.parse(startedAt)) : 0

  const scrollToLatest = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const node = viewport.current
    if (!node) return
    atBottom.current = true
    node.scrollTo({ top: node.scrollHeight, behavior })
    setHasNew(false)
  }, [])

  const onScroll = (): void => {
    const node = viewport.current
    if (!node) return
    const bottom = node.scrollHeight - node.scrollTop - node.clientHeight < 24
    atBottom.current = bottom
    if (bottom) setHasNew(false)
  }

  // New content follows only when the reader is already at the bottom.
  useLayoutEffect(() => {
    const node = viewport.current
    if (!node) return
    if (!atBottom.current) {
      setHasNew(true)
      return
    }
    node.scrollTop = node.scrollHeight
  }, [rounds, ask])

  useEffect(() => {
    scrollToLatest('instant')
    // One jump on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideChatId])

  const pending = usePendingSends(onSend, taskId ?? undefined)
  const submit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    const value = text.trim()
    if (!value || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    // The sentence lives in the bubble from now on; the box empties at once.
    setText('')
    setFiles([])
    try {
      await pending.submit(value, files)
      scrollToLatest()
    } catch {
      // The bubble marks itself; no extra toast.
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }
  const retry = (clientId: string): void => {
    void pending.retry(clientId).catch(() => undefined)
  }

  const key = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = (): void => setShort(vv.height < 560)
    update()
    vv.addEventListener('resize', update)
    return () => vv.removeEventListener('resize', update)
  }, [])

  const statusText = seen ? '看到了' : quotaText || background || (running && liveStep) || liveStatus(state, tool, target)
  // Waiting on the user is not work; the orange ring is for work only.
  const working = state !== 'waiting' && (running || state === 'working' || state === 'thinking' || state === 'speaking')

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-hasnew={hasNew ? '1' : '0'} data-running={running ? '1' : '0'} data-status={state}>
      <header className="relative z-20 shrink-0 border-b bg-background/95 backdrop-blur">
        <div className={cn('flex w-full items-center gap-2 px-3', short ? 'py-1.5' : 'flex-col gap-2 py-3')}>
          {short ? (
            <>
              {sideChatId && (
                <Link to="/" className="grid size-11 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label="回主对话">
                  <ArrowLeft className="size-6" />
                </Link>
              )}
              <PetMenuButton mobile open={menuOpen} onOpenChange={setMenuOpen} name={name} taskId={taskId} share={share} sideChats={sideChats} sideChatId={sideChatId} onOpen={onTap} {...(onNewSideChat ? { onNewSideChat } : {})}>
                <AgentStage clip={clip} mode={clipMode} portrait={portraitSmall ?? portrait} name={name} compact {...(onClipEnd ? { onClipEnd } : {})} {...(clipToken === undefined ? {} : { token: clipToken })} className={cn('size-8 shrink-0 rounded-full', framed && 'ring-2 ring-warn ring-offset-1 ring-offset-background')} />
              </PetMenuButton>
              <StatusBar working={working} statusText={statusText} elapsed={elapsed} onOpenStatus={onOpenStatus} />
            </>
          ) : (
            <>
              <div className="relative flex w-full items-center justify-center">
                {sideChatId && (
                  <Link to="/" className="absolute left-0 grid size-11 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label="回主对话">
                    <ArrowLeft className="size-6" />
                  </Link>
                )}
                <PetMenuButton mobile open={menuOpen} onOpenChange={setMenuOpen} name={name} taskId={taskId} share={share} sideChats={sideChats} sideChatId={sideChatId} onOpen={onTap} {...(onNewSideChat ? { onNewSideChat } : {})}>
                  <span className="relative block">
                    <span style={{ width: avatarSize, height: avatarSize }} className={cn('block shrink-0', framed && 'rounded-2xl ring-2 ring-warn ring-offset-1 ring-offset-background')}>
                      <AgentStage clip={clip} mode={clipMode} portrait={portraitSmall ?? portrait} name={name} {...(onClipEnd ? { onClipEnd } : {})} {...(clipToken === undefined ? {} : { token: clipToken })} className="size-full rounded-2xl" />
                    </span>
                    {working && <span aria-hidden className="pointer-events-none absolute -inset-[6px] animate-breathe rounded-2xl border-2 border-seal" />}
                  </span>
                </PetMenuButton>
              </div>
              <StatusBar working={working} statusText={statusText} elapsed={elapsed} onOpenStatus={onOpenStatus} boxed />
            </>
          )}
        </div>
        {statusPanel && !mobile && <div className="absolute top-full left-3 z-30">{statusPanel}</div>}
      </header>

      <div className="relative min-h-0 flex-1">
        {jump.visible && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 mx-auto flex w-full max-w-3xl justify-end bg-gradient-to-b from-background via-background/90 to-transparent px-3 pt-2 pb-3 md:px-6">
            <UnreadCapsule count={unread} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} />
          </div>
        )}
        <div ref={viewport} onScroll={onScroll} data-conversation className="scrollbar-thin h-full overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-3 pt-11 pb-3 md:px-6">
            {rounds.length === 0 ? (
              <div className="py-10">{empty}</div>
            ) : (
              rounds.map((round) => (
                <Fragment key={round.id}>
                  {jump.marked && round.id === firstUnreadRoundId && <UnreadDivider />}
                  <RoundBlock
                    round={round}
                    live={round.id === liveRoundId}
                    pet={pet}
                    taskId={taskId}
                    onOpenPage={onOpenPage}
                    {...(onOpenFile ? { onOpenFile } : {})}
                    {...(onRetry ? { onRetry } : {})}
                    {...(round.id === firstUnreadRoundId ? { unreadAnchor: round.id } : {})}
                  />
                </Fragment>
              ))
            )}
            {pending.items.map((item) => (
              <div key={item.clientId} className="mb-6 flex flex-col items-end gap-1.5" data-pending={item.status}>
                <div className="max-w-[85%] rounded-xl rounded-br-[4px] bg-secondary px-3.5 py-2 text-[0.94rem] leading-relaxed whitespace-pre-wrap">{item.text}</div>
                {item.status === 'sending' ? (
                  <span className="text-xs text-muted-foreground">发送中…</span>
                ) : (
                  <button type="button" className="text-xs text-warn hover:underline" onClick={() => retry(item.clientId)}>
                    还没发出去 · 重试
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-3xl shrink-0 px-3 pb-3 md:px-6 md:pb-4">
        {statusPanel && mobile && <div>{statusPanel}</div>}
        {hasNew && (
          <div className="pointer-events-none absolute -top-9 left-1/2 z-10 -translate-x-1/2">
            <button
              type="button"
              className="pointer-events-auto flex items-center gap-1 rounded-full border bg-popover px-2.5 py-1 text-[11px] shadow-sm"
              onClick={() => scrollToLatest()}
            >
              有新消息 <ArrowDown className="size-3" />
            </button>
          </div>
        )}
        {ask && (
          <div className="mb-2">
            <AskDock questionId={ask.questionId} question={ask.question} options={ask.options} mobile={mobile} onAnswer={onAnswer} />
          </div>
        )}
        <form
          onSubmit={(event) => void submit(event)}
          className="rounded-2xl border bg-card shadow-sm transition-colors focus-within:border-ring/50"
        >
          {files.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-3 pt-3">
              {files.map((file, index) => (
                <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1.5 rounded-md border bg-muted/60 py-1 pr-1 pl-2 text-xs">
                  <Paperclip className="size-3 text-muted-foreground" />
                  <span className="max-w-40 truncate">{file.name}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">{formatBytes(file.size)}</span>
                  <button
                    type="button"
                    className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    onClick={() => setFiles((previous) => previous.filter((_, i) => i !== index))}
                    aria-label={`移除 ${file.name}`}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            value={text}
            rows={1}
            onChange={(event) => {
              setText(event.target.value)
              onTyping?.(event.target.value !== '')
            }}
            onKeyDown={key}
            placeholder="说点什么"
            className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[0.95rem] leading-relaxed outline-none placeholder:text-muted-foreground/80"
          />
          <div className="flex items-center gap-1 px-2 pb-2">
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                if (picked.length) setFiles((previous) => [...previous, ...picked])
                event.target.value = ''
              }}
            />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className={cn('grid size-9 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground', MOBILE_ASK_H)}
              aria-label="添加附件"
            >
              <Paperclip className="size-4" />
            </button>
            <span className="flex-1" />
            {running && !text.trim() ? (
              <button
                type="button"
                onClick={onStop}
                className="grid size-9 place-items-center rounded-full bg-primary text-primary-foreground md:size-8"
                aria-label="停止"
              >
                <Square className="size-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={sending || !text.trim()}
                className="grid size-9 place-items-center rounded-full bg-primary text-primary-foreground transition-colors disabled:bg-muted disabled:text-muted-foreground md:size-8 dark:disabled:bg-secondary"
                aria-label="发送"
              >
                <Send className="size-4" />
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}

function StatusBar({ working, statusText, elapsed, onOpenStatus, boxed }: { working: boolean; statusText: string; elapsed: number; onOpenStatus?: () => void; boxed?: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpenStatus}
      data-status-bar
      className={cn(
        'flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 py-1 text-left text-xs',
        boxed ? 'bg-secondary/70 py-1 pr-2 pl-3 hover:bg-accent' : 'flex-1 hover:bg-accent',
        working ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      {working && <span aria-hidden className="size-1.5 shrink-0 animate-breathe rounded-full bg-seal" />}
      <span className="min-w-0 flex-1 truncate">
        {statusText}
        {elapsed > 0 && <span className="ml-1.5 text-[11px] text-muted-foreground">{formatDuration(elapsed)}</span>}
      </span>
      <ChevronDown className="size-4 shrink-0" />
    </button>
  )
}

const MENU_ROW = 'flex min-h-12 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-muted'

function PetMenuButton({
  mobile,
  open,
  onOpenChange,
  name,
  share,
  sideChats,
  sideChatId,
  onNewSideChat,
  onOpen,
  children,
}: {
  mobile?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  taskId?: string | null
  share?: ReactNode
  sideChats: SideChat[]
  sideChatId?: string | null
  onNewSideChat?: () => Promise<void>
  onOpen?: () => void
  children: ReactNode
}) {
  const close = (): void => onOpenChange(false)
  const raise = (): void => {
    onOpen?.()
    onOpenChange(true)
  }
  const create = async (): Promise<void> => {
    if (!onNewSideChat) return
    close()
    await onNewSideChat()
  }
  const list = (
    <>
      <button type="button" className={MENU_ROW} onClick={() => void create()} disabled={!onNewSideChat}>
        <MessageSquarePlus className="size-6 shrink-0" /> 新开旁聊
      </button>
      {sideChats.slice(0, 3).map((chat) => (
        <Link key={chat.id} to={`/side/${chat.id}`} onClick={close} className={cn(MENU_ROW, chat.id === sideChatId && 'bg-muted font-medium')}>
          <span className="min-w-0 flex-1 truncate">{sideChatName(chat, sideChats)}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{formatRelative(chat.at)}</span>
        </Link>
      ))}
      <Link to="/sides" onClick={close} className={MENU_ROW}>
        <Plus className="size-6 shrink-0" /> 全部旁聊
      </Link>
      <div className="my-1 border-t" />
      {share}
    </>
  )

  if (mobile) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetTrigger asChild><span role="button" aria-label={name} className="inline-flex" onClick={raise}>{children}</span></SheetTrigger>
        <SheetContent side="bottom" className="max-h-[70dvh] overflow-y-auto p-2 pb-5">
          <SheetHeader className="px-1 pb-1"><SheetTitle className="text-left">{name}</SheetTitle></SheetHeader>
          {list}
        </SheetContent>
      </Sheet>
    )
  }
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild><span role="button" aria-label={name} className="inline-flex" onClick={raise}>{children}</span></DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="w-64">
        <DropdownMenuLabel>{name}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {list}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
