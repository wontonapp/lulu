import type { AgentStepKind, RecommendItem } from '@cellar/shared'
import { ArrowDown, ArrowLeft, List, MessageSquarePlusLine, PawRow, type IconComponent } from '@/components/icons'
import { Fragment, cloneElement, useCallback, useEffect, useLayoutEffect, useRef, useState, isValidElement, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'

import { useBack } from '@/lib/back'
import { toast } from 'sonner'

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
import { useInputSuggestions } from '@/features/suggest/composer/engine'
import { useDictation } from '@/features/chat/use-dictation'
import { useTextareaDictation } from '@/features/chat/use-dictation-binding'
import { FileTiles } from '@/features/chat/attachment-tile'
import { chatHint, chatPhase, hasInput } from '@/features/chat/composer-actions'
import { AttachButton, COMPOSER_INPUT, ComposerActions, ComposerBar, GhostText } from '@/features/chat/composer-bar'
import { DictationButton, DictationRows } from '@/features/chat/voice-input'
import { SuggestionBar } from '@/features/suggest/suggestion-bar'
import { trackSuggestion } from '@/features/suggest/telemetry'
import type { SuggestContext, SuggestionProvider } from '@/features/suggest/types'

import { AgentStage } from './avatar'
import { useKeepPlace } from '@/features/chat/keep-place'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from '@/features/chat/unread-jump'
import { ReadWater } from '@/features/chat/read-water'
import type { OpenedFile } from './file-panel'

import { liveStatus, type AgentClip, type AgentState, type Ask, type PageRef, type Round, type SideChat } from './model'
import { RoundBlock } from './round'
import { statusIcon } from './step-icons'
import { Bubble, DayDivider, dayOf, BUBBLE_MINE } from '@/features/chat/bubble'
import { FoldLong } from './fold-long'
import { SendState } from '@/features/chat/send-state'
import type { SendResult } from '@/lib/pending-send'
import { useMe } from '@/features/auth/session'

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|heic|heif)$/i

function isImage(file: File): boolean {
  return file.type.startsWith('image/') || IMAGE_NAME.test(file.name)
}

function clipboardImages(data: DataTransfer): File[] {
  const files = Array.from(data.files).filter(isImage)
  if (files.length > 0) return files
  return Array.from(data.items ?? []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null
    return file && isImage(file) ? [file] : []
  })
}

export function looksLikeFileNames(data: DataTransfer): boolean {
  if (data.types.includes('text/html') || data.types.includes('text/uri-list')) return false
  const lines = data.getData('text/plain').trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return lines.length > 0 && lines.length <= 20 && lines.every((line) => {
    if (line.length > 255 || /[/\\:?#]/.test(line) || !IMAGE_NAME.test(line)) return false
    const stem = line.replace(IMAGE_NAME, '').trim()
    if (stem === '' || stem === '.') return false
    return !/\s/.test(line) || /^(截屏|Screenshot|Screen Shot|CleanShot|image|photo|IMG_)/i.test(line) || /\s\(\d+\)$/.test(stem)
  })
}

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
  onOlder,
  fetchingOlder,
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
  const [caret, setCaret] = useState<number | null>(0)
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  // A second Enter can land before the state has re-rendered.
  const sendingNow = useRef(false)
  const [, setTouched] = useState(0)
  // One request for older rounds at a time.
  const asking = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const putText = (next: string): void => {
    setText(next)
    onTyping?.(next !== '')
  }
  const voice = useDictation(useTextareaDictation({ scene: 'main_chat', box: textarea, setText: putText }))
  const addFiles = useCallback((list: FileList | File[] | null) => {
    if (!list) return
    const next = Array.from(list).filter(isImage)
    if (next.length) setFiles((previous) => [...previous, ...next])
  }, [])
  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const images = clipboardImages(event.clipboardData)
    if (images.length > 0) {
      event.preventDefault()
      addFiles(images)
      return
    }
    if (looksLikeFileNames(event.clipboardData)) toast('浏览器拿不到这个文件，请直接把图片拖进来')
  }
  const maxSeq = rounds.reduce((top, round) => Math.max(top, round.seq ?? 0), 0)

  useEffect(() => {
    const over = (event: DragEvent): void => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
    const drop = (event: DragEvent): void => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      const files = event.dataTransfer.files
      if (files.length > 0 && !Array.from(files).some(isImage)) toast('这里只能放图片')
      addFiles(files)
    }
    const enter = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [addFiles])

  useEffect(() => {
    if (!firstUnreadRoundId || rounds.some((round) => round.id === firstUnreadRoundId)) return
    void (onLoadUnread ?? NO_UNREAD_PAGE)().catch(() => undefined)
  }, [firstUnreadRoundId, rounds, onLoadUnread])


  const newest = rounds.at(-1)
  // The one owner of this list's position; see `useKeepPlace`.
  const place = useKeepPlace({ viewport, placeKey: taskId ?? null, rowAttr: 'data-round', tail: `${newest?.id ?? ''}:${newest?.bubbles.length ?? 0}:${ask?.questionId ?? ''}` })
  const { hasNew, toLatest: scrollToLatest } = place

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

  useEffect(() => {
    if (!draft || draft.seq === 0) return
    setText(draft.text)
    setCaret(draft.text.length)
    textarea.current?.focus()
    // Only a new pick overwrites the box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.seq])
  const submit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    const value = text.trim()
    if (!hasInput(value, files.length) || sendingNow.current) return
    sendingNow.current = true
    setSending(true)
    // The sentence lives in the bubble from now on; the box empties at once.
    setText('')
    setCaret(0)
    onTyping?.(false)
    setFiles([])
    try {
      voice.discard()
      await pending.submit(value, files)
      onMessageSubmitted?.(value)
      scrollToLatest()
    } catch {
      // The bubble marks itself; no extra toast.
    } finally {
      sendingNow.current = false
      setSending(false)
    }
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

  const suggest = useInputSuggestions({
    providers: suggestionProviders,
    base: suggestContext ?? { chatId: taskId ?? null, chatKind: 'main', projectId: null },
    text,
    cursor: caret,
    isMobile: mobile,
    enabled: suggestionProviders.length > 0,
    setText: (next) => {
      setText(next)
      setCaret(next.length)
    },
    focus: () => textarea.current?.focus(),
    onShown: (items) => {
      for (const item of items) if (item.source !== 'followup') trackSuggestion(item.source, 'shown', mobile ? 'mobile' : 'desktop')
    },
    onAccepted: (item) => trackSuggestion(item.source, 'accepted', mobile ? 'mobile' : 'desktop'),
  })
  const syncCaret = (): void => {
    const node = textarea.current
    if (!node) return
    setCaret(node.selectionStart === node.selectionEnd ? node.selectionStart : null)
  }
  const ghost = suggest.ghost

  const key = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (suggest.blocked()) {
      if (event.key === 'Enter' && !event.shiftKey) event.preventDefault()
      return
    }
    if (ghost && (event.key === 'Tab' || (event.key === 'ArrowRight' && caret === text.length))) {
      event.preventDefault()
      suggest.accept()
      return
    }
    if (ghost && event.key === 'Escape') {
      event.preventDefault()
      suggest.dismiss()
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') suggest.noteBackspace()
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }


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
            {visiblePending.map((item) => (
              <div key={item.clientId} className="mb-6 flex flex-col items-end gap-1.5" data-pending={item.status}>
                <div className="flex w-full items-center justify-end gap-1.5">
                  {item.status === 'failed' && (
                    <SendState status="failed" {...(item.error ? { error: item.error } : {})} onRetry={() => retry(item.clientId)} onDelete={() => pending.remove(item.clientId)} />
                  )}
                  <Bubble copy={item.text} {...(item.status === 'failed' ? {} : { delivery: item.status })} className={cn(BUBBLE_MINE, 'max-w-[85%] whitespace-pre-wrap')}>
                    <FoldLong>{item.text}</FoldLong>
                    <PendingFiles items={item.attachments} />
                  </Bubble>
                </div>
              </div>
            ))}
          </div>
          </ReadWater>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-background to-transparent" />
        </div>
      </div>

      <div className={cn(dock({ keyboard }), 'relative max-w-3xl md:px-6 md:pb-4')}>
        {hasNew && (
          <div className="pointer-events-none absolute -top-9 left-1/2 z-10 -translate-x-1/2">
            <button
              type="button"
              className="pointer-events-auto flex items-center gap-1 rounded-full border bg-popover px-2.5 py-1 text-[11px] shadow-sm"
              onClick={() => scrollToLatest('smooth')}
            >
              有新消息 <ArrowDown className="size-3" />
            </button>
          </div>
        )}
        {ask && (
          <div className="mb-2">
            <AskDock questionId={ask.questionId} question={ask.question} options={ask.options} recommend={ask.recommend} mobile={mobile} onAnswer={onAnswer} onInstall={onInstall} />
          </div>
        )}
        {mobile && <SuggestionBar items={suggest.chips} onPick={suggest.takeChip} />}
        <form onSubmit={(event) => void submit(event)}>
          <ComposerBar
            rows={
              <>
                <FileTiles files={files} onRemove={(index) => setFiles((previous) => previous.filter((_, i) => i !== index))} />
                <DictationRows voice={voice} />
              </>
            }
            start={
              <>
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
                <AttachButton onClick={() => fileInput.current?.click()} />
              </>
            }
            end={
              <>
                <DictationButton voice={voice} />
                <ComposerActions state={{ working: running, hasInput: hasInput(text, files.length), sending }} track="chat.send" onStop={onStop} />
              </>
            }
          >
            {ghost && <GhostText typed={text} ghost={ghost} />}
            <textarea
              ref={textarea}
              value={text}
              rows={1}
              onChange={(event) => {
                setText(event.target.value)
                syncCaret()
                onTyping?.(event.target.value !== '')
              }}
              onSelect={syncCaret}
              onKeyUp={syncCaret}
              onFocus={syncCaret}
              onCompositionStart={suggest.compositionStart}
              onCompositionEnd={() => {
                suggest.compositionEnd()
                syncCaret()
              }}
              onKeyDown={key}
              onPaste={onPaste}
              placeholder={chatHint(chatPhase({ working: running, asking: ask !== null, fresh: false }), '')}
              className={cn(COMPOSER_INPUT, 'field-sizing-content', ghost && 'placeholder:text-transparent')}
            />
          </ComposerBar>
        </form>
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
            <SheetHeader className="px-1 pb-1"><SheetTitle className="text-left">{name}</SheetTitle></SheetHeader>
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
            <DropdownMenuLabel>{name}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {list}
          </DropdownMenuContent>
        </DropdownMenu>
        {shareDialog}
      </>
    )
}
