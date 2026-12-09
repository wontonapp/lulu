import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime, type ThreadMessageLike } from '@assistant-ui/react'
import { ArrowDown, Paperclip } from '@/components/icons'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-media'
import { usePendingSends, type PendingSend, type SendResult } from '@/lib/pending-send'
import type { Scene } from '@/lib/voice'
import { useMe } from '@/features/auth/session'
import { dock } from '@/features/shell/dock'
import { useKeyboard } from '@/features/shell/screen'
import { cn } from '@/lib/utils'
import { Bubble, BUBBLE_MINE } from './bubble'
import { SendState } from './send-state'

import { Composer } from './composer'
import { hasInput } from './composer-actions'
import { AssistantMessage, MessageFooter, UnreadMarker, UserMessage } from './message-rows'
import { useTaskContext } from './task-context'
import { UnreadCapsule, useUnreadJump } from './unread-jump'
import { useInputSuggestions } from '@/features/suggest/composer/engine'
import { trackSuggestion } from '@/features/suggest/telemetry'
import type { SuggestContext, SuggestionProvider } from '@/features/suggest/types'
import { ProcessFoldStoreContext, type ProcessFoldState } from './process-group'
import { ReadWater } from './read-water'
import { ThreadScrollAnchorContext, useThreadScrollFollow } from './use-scroll-follow'

import { useDictation } from './use-dictation'
import { useTextareaDictation } from './use-dictation-binding'
import { SentFileTiles } from './attachment-tile'
import { TOP_ROOM } from '@/components/page-header'

const NO_UNREAD_PAGE = async (): Promise<void> => {
  throw new Error('未读消息没加载出来')
}

export interface ThreadProps {
  messages: ThreadMessageLike[]
  /** Task is doing work: shows the stop button; input stays open for interjections. */
  working: boolean
  readOnly?: boolean
  placeholder: string
  onSend: (text: string, files: File[], clientId: string) => Promise<SendResult | void>
  onTyping?: (hasText: boolean) => void
  onStop?: () => Promise<void> | void
  empty?: ReactNode
  banner?: ReactNode
  autoFocus?: boolean
  /** Rendered in the composer footer, e.g. a project picker. */
  composerLeading?: ReactNode
  /** Picked preview elements shown above the input until the message is sent. */
  composerPicks?: { key: string; label: string; onRemove: () => void }[]
  /** Bump to focus the composer (mobile pick flow). */
  composerFocus?: number
  /** Rendered under the composer on an empty thread (template cards). */
  extra?: ReactNode
  /** Keep the composer at the bottom on an empty thread instead of centering it. */
  lowerEmpty?: boolean
  /** Fills the composer when `seq` changes (template pick). */
  draft?: { text: string; seq: number } | null
  /** Prompt for a required upload, e.g. "数据表（Excel / CSV）". */
  slot?: string | null
  slotFiles?: File[]
  onSlotFiles?: (files: File[]) => void
  /** Stable key for the composer draft (task id or "new"). */
  draftKey: string
  /** Upload progress while `onSend` runs. */
  sendProgress?: { done: number; total: number; name: string } | null
  /** Messages from the agent since this visit started. */
  unread?: number
  /** Message id of the first unread reply. */
  firstUnreadId?: string | null
  /** First unread message seq when the chat opened; undefined outside side chats. */
  firstUnreadSeq?: number | null
  /** The chat's first page has loaded, so an empty list really is empty. */
  ready?: boolean
  /** Pull (or wait for) history until the first unread message is rendered. */
  onLoadUnread?: () => Promise<void>
  /** Highest message seq that became visible, for the read cursor. */
  onSeen?: (seq: number) => void
  /** Pull older messages when the reader nears the top. */
  onOlder?: () => void
  /** An older page is on its way. */
  fetchingOlder?: boolean
  /** Where suggestions read their chat context from; providers do the rest. */
  suggestContext?: Omit<SuggestContext, 'text' | 'cursor' | 'isMobile'>
  /** Suggestion sources, already assembled by the page. */
  suggestionProviders?: readonly SuggestionProvider[]
  /** Fired after a line actually reached `onSend`. */
  onMessageSubmitted?: (text: string) => void
  /** Rendered under the newest assistant message (follow-up chips). */
  renderLastAssistantFooter?: (message: ThreadMessageLike) => ReactNode
  /** Which polish style the dictation asks for. */
  scene?: Scene
}

export function Thread({
  messages,
  working,
  readOnly,
  placeholder,
  onSend,
  onTyping,
  onStop,
  empty,
  banner,
  extra,
  lowerEmpty,
  composerLeading,
  composerPicks,
  composerFocus,
  autoFocus,
  draft,
  slot,
  slotFiles = [],
  onSlotFiles,
  draftKey,
  sendProgress,
  unread = 0,
  firstUnreadId = null,
  firstUnreadSeq,
  ready = true,
  onLoadUnread,
  onSeen,
  onOlder,
  fetchingOlder,
  suggestContext,
  suggestionProviders = [],
  onMessageSubmitted,
  renderLastAssistantFooter,
  scene = 'main_chat',
}: ThreadProps) {
  const keyboard = useKeyboard()
  const [files, setFiles] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [sending, setSending] = useState(false)
  const [typed, setTyped] = useState('')
  const [caret, setCaret] = useState<number | null>(0)
  const mobile = useIsMobile()
  const { taskId } = useTaskContext()
  const sendingRef = useRef(false)
  const me = useMe()
  const draftStorage = `atelier.draft.${me.data?.id ?? 'anon'}.${draftKey}`
  const filesRef = useRef<File[]>([])
  filesRef.current = files
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const anchor = useRef<{ height: number; first: string | undefined } | null>(null)
  // An empty page or a failed request settles without moving the first item.
  useEffect(() => {
    if (!fetchingOlder && anchor.current) anchor.current = null
  }, [fetchingOlder])
  // A side chat or task switch reuses the component; its scroll is new.
  useEffect(() => {
    anchor.current = null
  }, [draftKey])
  useEffect(() => {
    if (composerFocus) composerRef.current?.focus()
  }, [composerFocus])
  const pending = usePendingSends(onSend, draftKey, me.data?.id)
  const retry = (clientId: string): void => {
    void pending.retry(clientId).catch(() => undefined)
  }
  const viewport = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const centered = messages.length === 0 && !!empty && !lowerEmpty
  const anchorId = firstUnreadId
  // Older pages go in above; compensate before auto-follow runs so the reading spot stays put.
  const holdForPrepend = useCallback((): boolean => {
    const held = anchor.current
    const node = viewport.current
    if (!held || !node) return false
    if (messages[0]?.id !== held.first) {
      node.scrollTop += node.scrollHeight - held.height
      anchor.current = null
    }
    return true
  }, [messages])
  const maxSeq = messages.reduce((top, message) => {
    const seq = (message.metadata as { custom?: { seq?: unknown } } | undefined)?.custom?.seq
    return typeof seq === 'number' ? Math.max(top, seq) : top
  }, 0)
  const processFolds = useMemo(() => new Map<string, ProcessFoldState>(), [draftKey])
  const scrollFollow = useThreadScrollFollow({
    viewport,
    content: contentRef,
    active: !centered,
    resetKey: draftKey,
    forceCount: pending.items.length,
    contentSignal: messages,
    beforeFollow: holdForPrepend,
    placeKey: draftKey === 'new' ? null : `thread:${draftKey}`,
  })
  const jump = useUnreadJump({ count: unread, anchorId, viewport, loadAnchor: onLoadUnread ?? NO_UNREAD_PAGE, onJump: scrollFollow.stopFollowing })
  const clientIds = useMemo(
    () => new Set(messages.flatMap((message) => typeof message.metadata?.custom?.clientId === 'string' ? [message.metadata.custom.clientId] : [])),
    [messages],
  )
  const readClients = useMemo(
    () => messages.flatMap((message) => message.metadata?.custom?.read === true && typeof message.metadata.custom.clientId === 'string' ? [message.metadata.custom.clientId] : []),
    [messages],
  )
  // The real message owns the bubble now; its client id ties the two.
  useEffect(() => {
    pending.markRead(readClients)
  }, [readClients, pending])
  useEffect(() => {
    pending.reconcile(messages.flatMap((message) => (message.role === 'user' ? [{ clientId: typeof message.metadata?.custom?.clientId === 'string' ? message.metadata.custom.clientId : undefined, text: typeof message.content === 'string' ? message.content : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('') }] : [])))
  }, [messages, pending])
  const visiblePending = pending.items.filter((item) => !clientIds.has(item.clientId))
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    // Kept false on purpose: the composer must stay usable while the task runs
    // (interjections). Stop has its own button below.
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async (message) => {
      await submit(typeof message.content === 'string' ? message.content : message.content.map((p) => (p.type === 'text' ? p.text : '')).join(''))
    },
  })
  async function submit(raw: string): Promise<void> {
    const text = raw.trim()
    if (!hasInput(text, filesRef.current.length, slotFiles.length, composerPicks?.length ?? 0) || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    const pendingFiles = filesRef.current
    // The bubble owns the sentence now; the box empties at once.
    runtime.thread.composer.setText('')
    setTyped('')
    setCaret(0)
    setFiles([])
    sessionStorage.removeItem(draftStorage)
    try {
      voice.discard()
      await pending.submit(text, pendingFiles)
      onMessageSubmitted?.(text)
      onTyping?.(false)
    } catch {
      // The bubble marks itself; no extra toast.
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const voice = useDictation(useTextareaDictation({
    scene,
    box: composerRef,
    setText: (text) => {
      runtime.thread.composer.setText(text)
      setTyped(text)
      rememberDraft(text)
      setCaret(text.length)
    },
  }), { resetKey: draftKey })
  const restored = useRef<string | null>(null)
  useEffect(() => {
    // Dev StrictMode runs effects twice; one restore per draft key, including
    // side chats that reuse this component.
    if (restored.current === draftStorage) return
    restored.current = draftStorage
    const saved = sessionStorage.getItem(draftStorage)
    runtime.thread.composer.setText(saved ?? '')
    setTyped(saved ?? '')
    setCaret(saved?.length ?? 0)
    // Restore once per task; later typing must not be overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorage])
  useEffect(() => {
    if (draft && draft.seq > 0) {
      runtime.thread.composer.setText(draft.text)
      setTyped(draft.text)
      setCaret(draft.text.length)
      sessionStorage.setItem(draftStorage, draft.text)
      composerRef.current?.focus()
    }
    // Only a new template pick should overwrite what the user typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.seq])

  const rememberDraft = (value: string): void => {
    if (value) sessionStorage.setItem(draftStorage, value)
    else sessionStorage.removeItem(draftStorage)
  }

  const addFiles = useCallback((list: FileList | File[] | null) => {
    if (!list) return
    const next = Array.from(list)
    if (next.length) setFiles((prev) => [...prev, ...next])
  }, [])

  const onDrop = (event: DragEvent): void => {
    event.preventDefault()
    setDragging(false)
    if (!readOnly) addFiles(event.dataTransfer.files)
  }


  // The only suggestion wiring here: one engine, one strip, one ghost line.
  const suggest = useInputSuggestions({
    providers: suggestionProviders,
    base: suggestContext ?? { chatId: taskId, chatKind: 'side', projectId: null },
    text: typed,
    cursor: caret,
    isMobile: mobile,
    enabled: suggestionProviders.length > 0,
    setText: (next) => {
      runtime.thread.composer.setText(next)
      setTyped(next)
      rememberDraft(next)
      setCaret(next.length)
    },
    focus: () => composerRef.current?.focus(),
    onShown: (items) => {
      for (const item of items) if (item.source !== 'followup') trackSuggestion(item.source, 'shown', mobile ? 'mobile' : 'desktop')
    },
    onAccepted: (item) => trackSuggestion(item.source, 'accepted', mobile ? 'mobile' : 'desktop'),
  })

  const composer = readOnly ? null : (
    <Composer
      mobile={mobile}
      composerRef={composerRef}
      typed={typed}
      setTyped={setTyped}
      caret={caret}
      setCaret={setCaret}
      rememberDraft={rememberDraft}
      files={files}
      setFiles={setFiles}
      addFiles={addFiles}
      sending={sending}
      suggest={suggest}
      voice={voice}
      working={working}
      placeholder={placeholder}
      autoFocus={autoFocus}
      onTyping={onTyping}
      onStop={onStop}
      composerLeading={composerLeading}
      composerPicks={composerPicks}
      slot={slot}
      slotFiles={slotFiles}
      onSlotFiles={onSlotFiles}
      sendProgress={sendProgress}
      onSubmit={(text) => void submit(text)}
    />
  )
  return (
    <AssistantRuntimeProvider runtime={runtime}>
    <ProcessFoldStoreContext.Provider value={processFolds}>
    <ThreadScrollAnchorContext.Provider value={scrollFollow.preserveAnchor}>
    <MessageFooter.Provider value={typed === '' ? renderLastAssistantFooter ?? null : null}>
      <div
        className="relative flex h-full min-h-0 flex-col"
        onDragOver={(e) => {
          if (readOnly || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false)
        }}
        onDrop={(event) => {
          onDrop(event)
        }}
      >
        {centered ? (
          <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
            <div className="scrollbar-thin flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-[calc(var(--top,var(--bar))+2.5rem)] pb-10">
              <div className="my-auto w-full max-w-2xl space-y-5">
                {empty}
                {banner}
                {composer}
                {extra}
              </div>
            </div>
          </ThreadPrimitive.Root>
        ) : (
        <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
          {/* Floats over the list: taking room above it would push every line down as it comes and goes. */}
          {jump.visible && (
            <div data-unread-float className={cn('pointer-events-none absolute inset-x-0 top-0 z-[15] mx-auto flex w-full max-w-3xl justify-end px-page md:px-6', TOP_ROOM)}>
              <div className="pointer-events-auto"><UnreadCapsule count={jump.count} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} /></div>
            </div>
          )}
          <ThreadPrimitive.Viewport
            ref={viewport}
            data-thread-viewport
            // `useThreadScrollFollow` is the only owner of this list's position.
            autoScroll={false}
            scrollToBottomOnInitialize={false}
            scrollToBottomOnRunStart={false}
            scrollToBottomOnThreadSwitch={false}
            onScroll={(event) => {
              const node = event.currentTarget
              if (node.scrollTop < 80 && onOlder && !fetchingOlder && anchor.current === null) {
                anchor.current = { height: node.scrollHeight, first: messages[0]?.id }
                onOlder()
              }
            }}
            className="scrollbar-thin relative h-full overflow-x-hidden overflow-y-auto"
          >
            <div ref={contentRef}>
              <ReadWater viewport={viewport} firstUnreadSeq={firstUnreadSeq} ready={ready} maxSeq={maxSeq} resetKey={draftKey} enabled={firstUnreadSeq !== undefined && messages.length > 0} onSeen={onSeen}>
              {messages.length === 0 && visiblePending.length === 0 && empty && <div className="mx-auto w-full max-w-3xl px-page pt-[calc(var(--top,var(--bar))+1.5rem)] pb-4 md:px-6">{empty}</div>}
              {(messages.length > 0 || visiblePending.length > 0) && (
                <div className={cn('mx-auto w-full max-w-3xl px-page pb-4 md:px-6', TOP_ROOM)}>
                  <UnreadMarker.Provider value={{ anchor: anchorId, marked: jump.marked }}>
                    <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
                  </UnreadMarker.Provider>
{visiblePending.map((item) => (
                    <div key={item.clientId} className="mb-6 flex flex-col items-end gap-1.5 md:mb-3" data-pending={item.status}>
                      <div className="flex w-full items-center justify-end gap-1.5">
                        {item.status === 'failed' && (
                          <SendState status="failed" {...(item.error ? { error: item.error } : {})} onRetry={() => retry(item.clientId)} onDelete={() => pending.remove(item.clientId)} />
                        )}
                        <Bubble className={cn(BUBBLE_MINE, 'max-w-[85%] whitespace-pre-wrap')}>
                          {item.text}
                          <SentFileTiles files={item.files} status={item.status} className="mt-1.5" />
                        </Bubble>
                      </div>
                      {item.status !== 'failed' && <SendState status={item.status} className="mr-1" />}
                    </div>
                  ))}
                </div>
              )}
              </ReadWater>
            </div>
          </ThreadPrimitive.Viewport>
          {scrollFollow.showScrollButton && (
            <Button
              type="button"
              data-scroll-latest
              variant="outline"
              size="sm"
              onClick={scrollFollow.scrollToBottom}
              className="absolute bottom-3 left-1/2 z-10 h-8 -translate-x-1/2 gap-1 rounded-full bg-background/95 px-3 text-xs shadow-sm backdrop-blur-xs"
              aria-label="回到最新"
            >
              <ArrowDown className="size-3.5" />
              回到最新
            </Button>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-background to-transparent" />
          </div>

          <div className={cn(dock({ alone: true, keyboard }), 'max-w-3xl md:px-6 md:pb-5')}>
            {banner}
            {composer}
          </div>
        </ThreadPrimitive.Root>
        )}

        {dragging && (
          <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-xl border-2 border-dashed border-ring/50 bg-background/80 backdrop-blur-sm">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Paperclip className="size-4" /> 松手添加附件
            </div>
          </div>
        )}
      </div>
    </MessageFooter.Provider>
    </ThreadScrollAnchorContext.Provider>
    </ProcessFoldStoreContext.Provider>
    </AssistantRuntimeProvider>
  )
}

