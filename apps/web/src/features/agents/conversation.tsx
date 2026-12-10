import type { AgentStepKind, RecommendItem } from '@cellar/shared'
import { ArrowLeft, List, MessageSquarePlusLine, PawRow, type IconComponent } from '@/components/icons'
import { Fragment, cloneElement, useEffect, useLayoutEffect, useRef, useState, isValidElement, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'

import { useBack } from '@/lib/back'

import { AskDock } from '@/features/chat/ask-dock'
import { LinkStatus } from '@/components/network-status'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { describeError } from '@/lib/errors'
import { usePendingSends } from '@/lib/pending-send'
import { PendingFiles } from '@/features/chat/pending-files'
import { useIsMobile } from '@/hooks/use-media'
import { dock } from '@/features/shell/dock'
import { useKeyboard } from '@/features/shell/screen'
import { cn } from '@/lib/utils'
import { ChatComposer, type ComposerPayload } from '@/features/chat/chat-composer'
import { isImage } from '@/features/chat/attach-files'
import { chatHint, chatPhase } from '@/features/chat/composer-actions'
import type { SuggestContext, SuggestionProvider } from '@/features/suggest/types'

import { AgentStage } from './avatar'
import { useKeepPlace } from '@/features/chat/keep-place'
import { NewMessagesCapsule } from '@/features/chat/capsules'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import { ReadWater } from '@/features/chat/read-water'
import type { OpenedFile } from './file-panel'

import { liveStatus, previousTurn, type AgentClip, type AgentState, type Ask, type PageRef, type Round, type SideChat } from './model'
import { RoundBlock } from './round'
import { useBubbleTarget } from './use-bubble-target'
import { statusIcon } from './step-icons'
import { Bubble, DayDivider, dayOf, BUBBLE_MINE } from '@/features/chat/bubble'
import { FoldLong } from './fold-long'
import { SendState } from '@/features/chat/send-state'
import type { SendResult } from '@/lib/pending-send'
import { isImageOnly } from '@/features/chat/image-message'
import { useMe } from '@/features/auth/session'

export interface ConversationProps {
  name: string
  portrait: string | null
  portraitFallback?: string | null
  transparentPortrait?: boolean
  framed?: boolean
  portraitSmall?: string | null
  state: AgentState
  background?: string | null
  quotaText?: string | null
  clip: AgentClip | null
  clipMode?: 'loop' | 'once'
  playClip?: boolean
  onClipEnd?: () => void
  rounds: Round[]
  /** The round the pet is working on right now. */
  liveRoundId: string | null
  onTyping?: (hasText: boolean) => void
  /** Pull the round before the oldest one loaded. */
  onOlder?: () => void
  /** An older page is on its way. */
  fetchingOlder?: boolean
  /** The newest page of history is in. */
  historyReady?: boolean
  /** The last older page failed to load. */
  historyFailed?: boolean
  running: boolean
  ask: Ask | null
  sideChats: SideChat[]
  sideChatId?: string | null
  onOpenStatus?: () => void
  statusPanel?: ReactNode
  onOpenPage: (page: PageRef) => void
  onOpenFile?: (file: OpenedFile) => void
  onAnswer: (text: string) => Promise<void>
  onInstall?: (item: RecommendItem, proposalId: string) => Promise<string>
  onNewSideChat?: () => Promise<void>
  onStop: () => Promise<void> | void
  onRetry?: (round: Round) => void
  onRetryDelivery?: (roundId: string) => void
  onSend: (text: string, files: File[], clientId: string, typing: boolean | undefined, row: (item: import('@/lib/upload-queue').UploadItem) => void, ack: () => void, attachments: import('@/lib/upload-queue').UploadItem[]) => Promise<SendResult | void>
  empty?: React.ReactNode
  /** The task share dialog sits with the other header actions. */
  share?: ReactNode
  pet?: { name: string; portrait: string | null; portraitFallback?: string | null; transparentPortrait?: boolean } | null
  /** A tap plays the signature clip once. */
  onTap?: () => void
  clipToken?: number
  /** The reader tapped for this clip; it does not wait for the one on screen. */
  clipNow?: boolean
  /** What the step under way is, for the capsule's icon. */
  stepKind?: AgentStepKind | null
  taskId?: string | null
  /** Messages from someone else since this visit started. */
  unread?: number
  /** The first unread round; the jump scrolls to its marker. */
  firstUnreadRoundId?: string | null
  /** First unread message seq when the chat opened; null when all was read. */
  firstUnreadSeq?: number | null
  /** The chat's first page has loaded, so an empty list really is empty. */
  ready?: boolean
  /** Pull older history until the first unread round is rendered. */
  onLoadUnread?: () => Promise<void>
  /** Highest message seq that became visible, for the read cursor. */
  onSeen?: (seq: number) => void
  /** Safety digest and live status strip under the crown. */
  systemTop?: ReactNode
  /** Where suggestions read their chat context from. */
  suggestContext?: Omit<SuggestContext, 'text' | 'cursor' | 'isMobile'>
  suggestionProviders?: readonly SuggestionProvider[]
  /** Fired after a line actually reached `onSend`. */
  onMessageSubmitted?: (text: string) => void
  /** Rendered under the newest round (follow-up chips). */
  renderRoundFooter?: (round: Round) => ReactNode
  /** Fills the box when `seq` changes (follow-up chip). */
  draft?: { text: string; seq: number } | null
}

const AVATAR_SIZE = 96

const NO_UNREAD_PAGE = async (): Promise<void> => {
  throw new Error('未读消息没加载出来')
}

/** When a round began, for the day line above it. */
function startOf(round: Round | undefined): string | null {
  return round?.user?.at ?? round?.at ?? null
}

export function Conversation({
  name,
  portrait,
  portraitFallback,
  transparentPortrait,
  portraitSmall,
  framed,
  state,
  background = null,
  quotaText = null,
  clip,
  clipMode = 'loop',
  playClip = false,
  onClipEnd,
  rounds,
  liveRoundId,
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
  onInstall,
  onNewSideChat,
  onStop,
  onRetry,
  onRetryDelivery,
  onSend,
  empty,
  share,
  pet,
  onTap,
  clipToken,
  clipNow = false,
  stepKind = null,
  taskId,
  unread = 0,
  firstUnreadRoundId = null,
  firstUnreadSeq,
  ready = true,
  onLoadUnread,
  onSeen,
  systemTop,
  onOlder,
  fetchingOlder,
  historyReady = false,
  historyFailed = false,
  suggestContext,
  suggestionProviders = [],
  onMessageSubmitted,
  renderRoundFooter,
  draft,
}: ConversationProps) {
  const mobile = useIsMobile()
  const [search] = useSearchParams()
  const avatarSize = Number(search.get('avatar')) || AVATAR_SIZE
  const viewport = useRef<HTMLDivElement>(null)
  const keyboard = useKeyboard()
  const [menuOpen, setMenuOpen] = useState(false)
  const [text, setText] = useState('')
  // One request for older rounds at a time.
  const asking = useRef(false)
  const maxSeq = rounds.reduce((top, round) => Math.max(top, round.seq ?? 0), 0)

  useEffect(() => {
    if (!firstUnreadRoundId || rounds.some((round) => round.id === firstUnreadRoundId)) return
    void (onLoadUnread ?? NO_UNREAD_PAGE)().catch(() => undefined)
  }, [firstUnreadRoundId, rounds, onLoadUnread])


  const newest = rounds.at(-1)
  // The one owner of this list's position; see `useKeepPlace`.
  const place = useKeepPlace({ viewport, placeKey: taskId ?? null, rowAttr: 'data-round', tail: `${newest?.id ?? ''}:${newest?.bubbles.length ?? 0}:${ask?.questionId ?? ''}`, tailValue: rounds.reduce((count, round) => count + round.bubbles.length, 0) })
  const { hasNew, toLatest: scrollToLatest } = place
  useBubbleTarget({ viewport, ready: historyReady, failed: historyFailed, hasOlder: Boolean(onOlder), loading: Boolean(fetchingOlder), loadOlder: onOlder ?? (() => undefined), stopFollowing: place.stopFollowing, signal: `${rounds.length}:${rounds.reduce((total, round) => total + round.bubbles.length, 0)}` })

  const onScroll = (): void => {
    const node = viewport.current
    if (!node) return
    if (node.scrollTop < 80 && onOlder && !fetchingOlder && !asking.current) {
      asking.current = true
      onOlder()
    }
  }
  useEffect(() => {
    if (!fetchingOlder) asking.current = false
  }, [fetchingOlder, taskId])

  const me = useMe()
  const pending = usePendingSends(onSend, taskId ?? undefined, me.data?.id)
  const pendingCount = pending.items.length
  const pendingState = pending.items.map((item) => `${item.clientId}:${item.status}`).join('|')
  const lastPending = useRef({ count: pendingCount, state: pendingState })
  useLayoutEffect(() => {
    const grew = pendingCount > lastPending.current.count
    const changed = pendingState !== lastPending.current.state
    lastPending.current = { count: pendingCount, state: pendingState }
    if (!grew && !changed) return
    // A failed row grows to show its retry; keep it above the input.
    if (!grew && !place.following()) return
    scrollToLatest()
  }, [pendingCount, pendingState])
  const jump = useUnreadJump({ count: unread, anchorId: firstUnreadRoundId, viewport, loadAnchor: onLoadUnread ?? NO_UNREAD_PAGE, onJump: place.stopFollowing })

  const submit = async ({ text: value, files }: ComposerPayload): Promise<void> => {
    await pending.submit(value, files)
    onMessageSubmitted?.(value)
    scrollToLatest()
  }
  const retry = (clientId: string): void => {
    void pending.retry(clientId).catch(() => undefined)
  }
  const visiblePending = pending.items.filter((item) => !rounds.some((round) => round.user?.clientId === item.clientId))
  useEffect(() => {
    pending.reconcile(rounds.flatMap((round) => (round.user ? [{ clientId: round.user.clientId, text: round.user.text }] : [])))
  }, [rounds, pending])
  useEffect(() => {
    pending.markRead(rounds.flatMap((round) => round.user?.read && round.user.clientId ? [round.user.clientId] : []))
  }, [rounds, pending])

  const statusText = quotaText || background || liveStatus(state)
  const StatusIcon = statusIcon({ paused: Boolean(quotaText), background: Boolean(background), state, stepKind })
  // Waiting on the user is not work.
  const working = state !== 'waiting' && (running || state === 'working')
  // The crown is tall only while there is work to watch; at rest it is a small
  // face and a name, and the conversation keeps the height.
  const big = working && !keyboard
  const crown = { '--pet-small': `${mobile ? 48 : 56}px`, '--pet-big': `${mobile ? 104 : avatarSize}px` } as CSSProperties
  const resting = !working && state !== 'waiting' && statusText === ''

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background" data-hasnew={hasNew ? '1' : '0'} data-running={running ? '1' : '0'} data-status={state}>
      {/* The veil sits under the unread capsule and the crown above it, so the capsule keeps its full colour. */}
      <div aria-hidden className="chat-top pointer-events-none absolute inset-0 z-10" data-big={big ? '1' : undefined} style={crown}>
        <div className="veil chat-veil" />
      </div>
      <header className="chat-top pointer-events-none absolute inset-0 z-20" data-big={big ? '1' : undefined} style={crown}>
        <div className="chat-top-row relative flex justify-center px-3">
          {sideChatId && <SideBack />}
          <LinkStatus place="corner" />
          <div className="chat-crown">
            <PetMenuButton mobile open={menuOpen} onOpenChange={setMenuOpen} name={name} taskId={taskId} share={share} sideChats={sideChats} sideChatId={sideChatId} onOpen={onTap} {...(onNewSideChat ? { onNewSideChat } : {})}>
              <span className="chat-crown-pet">
                <AgentStage clip={clip} mode={clipMode} motion={big || playClip} portrait={portraitSmall ?? portrait} fallback={portraitFallback} transparent={transparentPortrait} name={name} {...(onClipEnd ? { onClipEnd } : {})} {...(clipToken === undefined ? {} : { token: clipToken })} now={clipNow} className="size-full rounded-full bg-transparent" />
                {framed && <span aria-hidden className="chat-crown-ring border-warn" />}
              </span>
            </PetMenuButton>
            <StatusBar working={working} icon={resting ? null : StatusIcon} label={resting && name ? name : statusText} status={statusText} {...(onOpenStatus ? { onOpenStatus } : {})} open={Boolean(statusPanel)} />
            {statusPanel && <div className="pointer-events-auto absolute top-full left-1/2 z-30 -translate-x-1/2 pt-2">{statusPanel}</div>}
            {systemTop && <div className="pointer-events-auto absolute top-full left-1/2 z-[22] mt-2 w-[min(32rem,90vw)] -translate-x-1/2 space-y-1">{systemTop}</div>}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
        {/* Floats over the list: taking room above it would push every line down as it comes and goes. */}
        {jump.visible && (
          <div data-unread-float className="pointer-events-none absolute inset-x-0 top-0 z-[15] mx-auto flex w-full max-w-3xl justify-end px-page pt-[calc(5.5rem+env(safe-area-inset-top))] md:px-6 md:pt-[calc(6rem+env(safe-area-inset-top))]">
            <div className="pointer-events-auto">
              <UnreadCapsule count={jump.count} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} />
            </div>
          </div>
        )}
        <div ref={viewport} onScroll={onScroll} data-conversation className="scrollbar-thin absolute inset-0 overflow-x-hidden overflow-y-auto [overflow-anchor:none]">
          <ReadWater viewport={viewport} firstUnreadSeq={firstUnreadSeq} ready={ready} maxSeq={maxSeq} resetKey={taskId ?? ''} enabled={rounds.length > 0} onSeen={onSeen}>
          <div className={cn('mx-auto flex min-h-full w-full max-w-3xl flex-col px-page pb-3 md:px-6', rounds.length > 0 && 'justify-end', 'pt-[calc(5.5rem+env(safe-area-inset-top))] md:pt-[calc(6rem+env(safe-area-inset-top))]')}>
            {rounds.length === 0 ? (
              <div className="py-10">{empty}</div>
            ) : (
              rounds.map((round, index) => (
                <Fragment key={round.id}>
                  {dayOf(startOf(round)) !== '' && dayOf(startOf(round)) !== dayOf(startOf(rounds[index - 1])) && <DayDivider at={startOf(round)!} />}
                  {jump.marked && round.id === firstUnreadRoundId && <UnreadDivider />}
                  <RoundBlock
                    round={round}
                    previous={previousTurn(rounds, index)}
                    live={round.id === liveRoundId}
                    pet={pet}
                    taskId={taskId}
                    onOpenPage={onOpenPage}
                    onSend={onAnswer}
                    {...(onOpenFile ? { onOpenFile } : {})}
                    {...(onRetry ? { onRetry } : {})}
                    {...(onRetryDelivery ? { onRetryDelivery } : {})}
                    {...(round.id === firstUnreadRoundId ? { unreadAnchor: round.id } : {})}
                    {...(round.seq ? { seq: round.seq } : {})}
                  />
                  {round.id === rounds.at(-1)?.id && text === '' && renderRoundFooter?.(round)}
                </Fragment>
              ))
            )}
            {visiblePending.map((item) => {
              const images = isImageOnly(item.text, [...item.attachments.map((one) => one.name), ...item.files.map((one) => one.name)])
              return (
              <div key={item.clientId} className="mb-6 flex flex-col items-end gap-1.5" data-pending={item.status}>
                <div className="flex w-full items-center justify-end gap-1.5">
                  {item.status === 'failed' && !images && (
                    <SendState status="failed" {...(item.error ? { error: item.error } : {})} onRetry={() => retry(item.clientId)} onDelete={() => pending.remove(item.clientId)} />
                  )}
                  {images ? (
                    <PendingFiles
                      items={item.attachments}
                      files={item.files}
                      status={item.status}
                      {...(item.error ? { error: item.error } : {})}
                      onRetry={() => retry(item.clientId)}
                      onDelete={() => pending.remove(item.clientId)}
                      bare
                    />
                  ) : (
                    <Bubble copy={item.text} {...(item.status === 'failed' ? {} : { delivery: item.status })} className={cn(BUBBLE_MINE, 'max-w-[85%] whitespace-pre-wrap')}>
                      <FoldLong>{item.text}</FoldLong>
                      <PendingFiles items={item.attachments} />
                    </Bubble>
                  )}
                </div>
              </div>
            )})}
          </div>
          </ReadWater>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-background to-transparent" />
        </div>
      </div>

      <div className={cn(dock({ keyboard }), 'relative max-w-3xl md:px-6 md:pb-4')}>
        {place.newCount > 0 && (
          <div className="pointer-events-none absolute -top-9 left-1/2 z-10 -translate-x-1/2">
            <NewMessagesCapsule count={place.newCount} onLatest={() => scrollToLatest('smooth')} />
          </div>
        )}
        <ChatComposer
          value={text}
          onChange={setText}
          onSubmit={submit}
          draftKey={`main:${taskId ?? ''}`}
          scene="main_chat"
          sendTrack="chat.send"
          label="给噜噜发消息"
          placeholder={chatHint(chatPhase({ working: running, asking: ask !== null, fresh: false }), '')}
          running={running}
          onStop={onStop}
          onTyping={onTyping}
          fill={draft ?? null}
          suggestions={{ providers: suggestionProviders, context: suggestContext ?? { chatId: taskId ?? null, chatKind: 'main', projectId: null } }}
          attachments={{ accept: isImage, windowDrop: true, rejectNote: '这里只能放图片' }}
          above={
            ask && (
              <div className="mb-2">
                <AskDock questionId={ask.questionId} question={ask.question} options={ask.options} recommend={ask.recommend} mobile={mobile} onAnswer={onAnswer} onInstall={onInstall} />
              </div>
            )
          }
        />
      </div>
    </div>
  )
}

/** The shared back step in the conversation's own glass corner. */
function SideBack() {
  const back = useBack()
  return (
    <button type="button" onClick={back} data-back className="glass chat-corner left-3" aria-label="返回">
      <ArrowLeft className="size-5" />
    </button>
  )
}

/** What it is doing, in a few words. No clock and no counts: a running tally reads as pressure. */
function StatusBar({ working, icon: Icon, label, status, onOpenStatus, open }: { working: boolean; icon: IconComponent | null; label: string; status: string; onOpenStatus?: () => void; open: boolean }) {
  const look = cn('glass chat-crown-status', working ? 'text-foreground' : 'text-foreground/80')
  const text = (
    <>
      {Icon && <Icon aria-hidden data-status-icon className="size-3.5 shrink-0" />}
      <span className="min-w-0 truncate">{label}</span>
    </>
  )
  // At rest the capsule shows the name, which the face above already answers to;
  // a screen reader still hears the status.
  const spoken = label === status ? undefined : status
  if (!onOpenStatus) return <div data-status-bar data-kubai-trigger aria-label={spoken} className={look}>{text}</div>
  return (
    <button type="button" onClick={onOpenStatus} data-status-bar data-kubai-trigger aria-expanded={open} aria-label={spoken} className={look}>
      {text}
    </button>
  )
}

const MENU_ROW = 'flex min-h-12 w-full items-center gap-3 rounded-md px-3 text-left text-sm outline-none hover:bg-muted focus:bg-muted'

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
  const location = useLocation()
  const raise = (): void => {
    onOpen?.()
    onOpenChange(true)
  }
  const [shareOpen, setShareOpen] = useState(false)
  const shareTrigger = isValidElement(share)
    ? cloneElement(share as ReactElement<{ open?: boolean; dialog?: boolean; onOpenChange?: (next: boolean) => void }>, {
        open: shareOpen,
        dialog: false,
        onOpenChange: (next: boolean) => {
          setShareOpen(next)
          if (next) close()
        },
      })
    : share
  const shareDialog = isValidElement(share)
    ? cloneElement(share as ReactElement<{ open?: boolean; trigger?: boolean; onOpenChange?: (next: boolean) => void }>, { open: shareOpen, trigger: false, onOpenChange: setShareOpen })
    : null
  const list = (
    <>
      <Link to="/lulu" onClick={close} className={MENU_ROW}>
        <PawRow className="size-6 shrink-0" /> 噜噜
      </Link>
      <Link to="/sides" onClick={close} className={MENU_ROW}>
        <List className="size-6 shrink-0" /> 临时会话
      </Link>
      <Link to="/feedback" state={{ from: `${location.pathname}${location.search}` }} onClick={close} className={MENU_ROW}>
        <MessageSquarePlusLine className="size-6 shrink-0" /> 反馈
      </Link>
      <div className="my-1 border-t" />
      {shareTrigger}
    </>
  )

  if (mobile) {
    return (
      <>
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetTrigger asChild><span role="button" aria-label={name} className="inline-flex" onClick={raise}>{children}</span></SheetTrigger>
          <SheetContent side="bottom" className="max-h-[70dvh] overflow-y-auto p-2 pb-5">
            <SheetHeader className="px-1 pb-1"><SheetTitle className="truncate pr-7 text-left">{name}</SheetTitle></SheetHeader>
            {list}
          </SheetContent>
        </Sheet>
        {shareDialog}
      </>
    )
  }
    return (
      <>
        <DropdownMenu open={open} onOpenChange={onOpenChange}>
          <DropdownMenuTrigger asChild><span role="button" aria-label={name} className="inline-flex" onClick={raise}>{children}</span></DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="w-64">
            <DropdownMenuLabel className="truncate">{name}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {list}
          </DropdownMenuContent>
        </DropdownMenu>
        {shareDialog}
      </>
    )
}
