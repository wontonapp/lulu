import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type TextMessagePartProps,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import { ArrowDown, MoreHorizontal, Paperclip, Send, Square, MousePointerClick, X } from '@/components/icons'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Markdown } from '@/features/markdown'

import { Mark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useIsMobile } from '@/hooks/use-media'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePendingSends } from '@/lib/pending-send'
import { formatBytes } from '@/lib/format'
import { pickLabel, type PreviewPick } from '@/lib/pick'
import { cn } from '@/lib/utils'

import { DirectCard } from '@/features/computer/direct-card'
import { AttachmentChip } from './attachment-chip'
import { DATA_PARTS } from './data-parts'
import { useTaskContext } from './task-context'
import { ToolLine } from './tool-line'
import { UnreadCapsule, UnreadDivider, useUnreadJump } from './unread-jump'

const MAX_ROWS = 8

const NO_UNREAD_PAGE = async (): Promise<void> => {
  throw new Error('未读消息没加载出来')
}

const UnreadMarker = createContext<{ anchor: string | null; marked: boolean }>({ anchor: null, marked: false })

function MarkdownText({ text, status }: TextMessagePartProps) {
  return (
    <Markdown className="md" isAnimating={status.type === 'running'} mode={status.type === 'running' ? 'streaming' : 'static'}>
      {text}
    </Markdown>
  )
}

const PART_COMPONENTS = {
  Text: MarkdownText,
  tools: { Fallback: ToolLine },
  data: { by_name: DATA_PARTS },
}

function Thinking() {
  const busy = useAuiState((s) => (s.message.metadata as { custom?: { busy?: unknown } } | undefined)?.custom?.busy === true)
  const show = useAuiState((s) => {
    if (s.message.status?.type !== 'running') return false
    const last = s.message.content[s.message.content.length - 1]
    if (!last) return true
    // A running tool already shows its own spinner.
    if (last.type === 'tool-call') return last.result !== undefined
    if (last.type === 'data' && last.name === 'process') return false
    return last.type !== 'text'
  })
  if (!show) return null
  return (
    <div className="mt-2 flex items-center gap-2 px-2 text-[13px] text-muted-foreground">
      <span className="flex gap-1">
        <span className="size-1.5 animate-breathe rounded-full bg-seal" />
        <span className="size-1.5 animate-breathe rounded-full bg-seal [animation-delay:200ms]" />
        <span className="size-1.5 animate-breathe rounded-full bg-seal [animation-delay:400ms]" />
      </span>
      {busy ? '手上这一步做完就会看到你的消息' : '思考中'}
    </div>
  )
}

/**
 * "Send to main" on a side-chat reply: on hover for a mouse, in a one-item
 * menu on a phone. A sent reply keeps the label and can no longer fire.
 */
function SendToMain() {
  const { toMain, canToMain } = useTaskContext()
  const mobile = useIsMobile()
  const [pending, setPending] = useState(false)
  const custom = useAuiState(
    (s) => (s.message.metadata as { custom?: { roundId?: unknown; sentToMain?: unknown } } | undefined)?.custom,
  )
  const streaming = useAuiState((s) => s.message.status?.type === 'running')
  const roundId = typeof custom?.roundId === 'string' ? custom.roundId : null
  if (!canToMain || roundId === null || streaming) return null
  const sent = custom?.sentToMain === true
  const send = async (): Promise<void> => {
    setPending(true)
    try {
      await toMain(roundId)
    } finally {
      setPending(false)
    }
  }
  const label = sent ? '已发到主对话' : pending ? '正在发…' : '发到主对话'
  const action = (
    <button
      type="button"
      disabled={sent || pending}
      onClick={() => void send()}
      className="flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:hover:bg-transparent"
    >
      <Send className="size-3" />
      {label}
    </button>
  )
  if (!mobile) {
    return (
      <div className="absolute -top-1 right-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        {action}
      </div>
    )
  }
  return (
    <div className="mt-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="消息操作"
            className="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted"
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem disabled={sent || pending} onSelect={() => void send()}>
            <Send className="size-3.5" />
            {label}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function AssistantMessage() {
  const { pet } = useTaskContext()
  const { anchor: unreadAnchor, marked: unreadMarked } = useContext(UnreadMarker)
  const messageId = useAuiState((state) => state.message.id)
  const anchor = unreadAnchor !== null && messageId === unreadAnchor
  return (
    <>
      {anchor && unreadMarked && <UnreadDivider />}
      <div className="scroll-mt-14" {...(anchor ? { 'data-unread-anchor': unreadAnchor } : {})}>
        <MessagePrimitive.Root className="group relative mb-6">
          <span className="absolute top-0 left-0 hidden size-6 md:block">
            {pet?.portrait ? <img src={pet.portrait} alt={pet.name} className="size-full rounded-full object-cover" /> : <Mark className="size-6" />}
          </span>
          <div className="min-w-0 md:pl-9">
            <MessagePrimitive.Parts components={PART_COMPONENTS} />
            <Thinking />
            <SendToMain />
          </div>
        </MessagePrimitive.Root>
      </div>
    </>
  )
}

function UserMessage() {
  const { taskId } = useTaskContext()
  const attachments = useAuiState((s) => {
    const custom = (s.message.metadata as { custom?: { attachments?: unknown } } | undefined)?.custom
    return Array.isArray(custom?.attachments) ? (custom.attachments as string[]) : []
  })
  const picks = useAuiState((s) => {
    const custom = (s.message.metadata as { custom?: { picks?: unknown } } | undefined)?.custom
    return Array.isArray(custom?.picks) ? (custom.picks as PreviewPick[]) : []
  })
  return (
    <MessagePrimitive.Root className="mb-6 flex flex-col items-end gap-1.5">
      {picks.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
          {picks.map((pick, index) => (
            <span key={`${pick.selector}-${index}`} className="inline-flex max-w-full items-center gap-1 rounded-md border border-info/30 bg-info/8 px-2 py-0.5 text-[11px] text-info">
              <MousePointerClick className="size-3 shrink-0" />
              <span className="truncate">{pickLabel(pick)}</span>
            </span>
          ))}
        </div>
      )}
      <div className="max-w-[85%] rounded-xl rounded-br-[4px] bg-secondary px-3.5 py-2 text-[0.94rem] leading-relaxed whitespace-pre-wrap">
        <MessagePrimitive.Parts components={{ Text: ({ text }: TextMessagePartProps) => <>{text}</> }} />
      </div>
      {attachments.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
          {attachments.map((path) => (
            <AttachmentChip key={path} taskId={taskId} path={path} />
          ))}
        </div>
      )}
    </MessagePrimitive.Root>
  )
}

export interface ThreadProps {
  messages: ThreadMessageLike[]
  /** Task is doing work: shows the stop button; input stays open for interjections. */
  working: boolean
  readOnly?: boolean
  placeholder: string
  onSend: (text: string, files: File[], clientId: string) => Promise<void>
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
  /** When the first unread reply was written; the thread maps it to a message. */
  firstUnreadAt?: string | null
  /** Pull (or wait for) history until the first unread message is rendered. */
  onLoadUnread?: () => Promise<void>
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
  firstUnreadAt = null,
  onLoadUnread,
}: ThreadProps) {
  const [files, setFiles] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [sending, setSending] = useState(false)
  const [typed, setTyped] = useState('')
  const [atMax, setAtMax] = useState(false)
  const sendingRef = useRef(false)
  const draftStorage = `atelier.draft.${draftKey}`
  const filesRef = useRef<File[]>([])
  filesRef.current = files
  const inputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const slotInputRef = useRef<HTMLInputElement>(null)
  const pending = usePendingSends(onSend, draftKey)
  const retry = (clientId: string): void => {
    void pending.retry(clientId).catch(() => undefined)
  }
  const viewport = useRef<HTMLDivElement>(null)
  // Anchor by the first reply written after the boundary; message ids are
  // synthesized per turn, so the round alone is not enough here.
  const anchorId = useMemo(() => {
    const at = firstUnreadAt === null ? Number.NaN : Date.parse(firstUnreadAt)
    if (!Number.isFinite(at)) return null
    return messages.find((message) => message.role === 'assistant' && Date.parse(String(message.createdAt ?? '')) >= at)?.id ?? null
  }, [messages, firstUnreadAt])
  const jump = useUnreadJump({ count: unread, anchorId, viewport, loadAnchor: onLoadUnread ?? NO_UNREAD_PAGE })
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    // Kept false on purpose: the composer must stay usable while the task runs
    // (interjections). Stop has its own button below.
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async (message) => {
      const text = (typeof message.content === 'string' ? message.content : message.content.map((p) => (p.type === 'text' ? p.text : '')).join('')).trim()
      if (!text || sendingRef.current) return
      sendingRef.current = true
      setSending(true)
      const pendingFiles = filesRef.current
      // The bubble owns the sentence now; the box empties at once.
      runtime.thread.composer.setText('')
      setTyped('')
      setFiles([])
      sessionStorage.removeItem(draftStorage)
      try {
        await pending.submit(text, pendingFiles)
        onTyping?.(false)
      } catch {
        // The bubble marks itself; no extra toast.
      } finally {
        sendingRef.current = false
        setSending(false)
      }
    },
  })

  useEffect(() => {
    const saved = sessionStorage.getItem(draftStorage)
    if (saved) {
      runtime.thread.composer.setText(saved)
      setTyped(saved)
    }
    // Restore once per task; later typing must not be overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorage])
  useEffect(() => {
    if (draft && draft.seq > 0) {
      runtime.thread.composer.setText(draft.text)
      setTyped(draft.text)
      sessionStorage.setItem(draftStorage, draft.text)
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

  const stop = async (): Promise<void> => {
    if (!onStop) return
    setStopping(true)
    try {
      await onStop()
    } finally {
      setStopping(false)
    }
  }

  const composer = readOnly ? null : (
    <>
    {files.length > 0 && <DirectCard />}
              <ComposerPrimitive.Root
                style={{ viewTransitionName: 'composer' }}
                className="rounded-2xl border bg-card shadow-sm transition-colors focus-within:border-ring/60"
              >
                {slot && (
                  <div className="m-2 mb-0 flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
                    <Paperclip className="size-3.5" />
                    <span>这个模板需要：{slot}</span>
                    <input
                      ref={slotInputRef}
                      type="file"
                      hidden
                      onChange={(event) => {
                        const picked = Array.from(event.target.files ?? [])
                        if (picked.length) onSlotFiles?.(picked)
                        event.target.value = ''
                      }}
                    />
                    <Button variant="outline" size="sm" className="h-7" onClick={() => slotInputRef.current?.click()}>
                      选择文件
                    </Button>
                    {slotFiles.map((file, index) => (
                      <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1 rounded border bg-muted/60 py-0.5 pr-1 pl-2">
                        <span className="max-w-32 truncate">{file.name}</span>
                        <button
                          type="button"
                          className="rounded p-0.5 hover:bg-background"
                          aria-label={`移除 ${file.name}`}
                          onClick={() => onSlotFiles?.(slotFiles.filter((_, i) => i !== index))}
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {!slot && files.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 px-3 pt-3">
                    {files.map((file, index) => (
                      <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1.5 rounded-md border bg-muted/60 py-1 pr-1 pl-2 text-xs">
                        <Paperclip className="size-3 text-muted-foreground" />
                        <span className="max-w-40 truncate">{file.name}</span>
                        <span className="font-mono text-[10px] text-muted-foreground">{formatBytes(file.size)}</span>
                        <button
                          type="button"
                          className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                          onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))}
                          aria-label={`移除 ${file.name}`}
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {sending && (
                  <div className="flex items-center gap-2 px-4 pt-3 text-xs text-muted-foreground">
                    <Spinner className="size-3" />
                    {sendProgress ? `正在传第 ${sendProgress.done + 1}/${sendProgress.total} 个：${sendProgress.name}` : '正在发送…'}
                  </div>
                )}
                {composerPicks && composerPicks.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 px-3 pt-3">
                    {composerPicks.map((pick) => (
                      <span key={pick.key} className="inline-flex max-w-full items-center gap-1 rounded-md border border-info/30 bg-info/8 py-0.5 pr-1 pl-2 text-[11px] text-info">
                        <span className="truncate">{pick.label}</span>
                        <button type="button" className="rounded p-0.5 hover:bg-background" onClick={pick.onRemove} aria-label={`移除 ${pick.label}`}>
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <ComposerPrimitive.Input
                  ref={composerRef}
                  autoFocus={autoFocus}
                  placeholder={placeholder}
                  submitMode="enter"
                  onChange={(event) => {
                    rememberDraft(event.target.value)
                    setTyped(event.target.value)
                    onTyping?.(event.target.value !== '')
                  }}
                  onPaste={(event) => {
                    // Pasted screenshots and files become attachments, like dropping them.
                    const pasted = Array.from(event.clipboardData.files)
                    if (pasted.length === 0) return
                    event.preventDefault()
                    addFiles(pasted)
                  }}
                  minRows={2}
                  maxRows={MAX_ROWS}
                  onHeightChange={(height, { rowHeight }) => setAtMax(height > rowHeight * MAX_ROWS)}
                  className={cn(
                    'block w-full resize-none overflow-x-hidden bg-transparent px-4 pt-3 pb-1 text-[0.95rem] leading-relaxed outline-none placeholder:text-muted-foreground/80',
                    atMax ? 'scrollbar-thin overflow-y-auto' : 'overflow-y-hidden',
                  )}
                />
                <div className="flex items-center gap-1 px-2 pb-2">
                  <input ref={inputRef} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="size-9 text-muted-foreground md:size-8" onClick={() => inputRef.current?.click()} aria-label="添加附件">
                        <Paperclip />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>添加附件，也可以直接拖进来</TooltipContent>
                  </Tooltip>
                  {composerLeading}
                  <span className="flex-1" />
                  {working && onStop && (
                    <Button variant="outline" size="sm" className="h-9 gap-1.5 md:h-8" onClick={() => void stop()} disabled={stopping}>
                      {stopping ? <Spinner /> : <Square className="size-3 fill-current" />}
                      停止
                    </Button>
                  )}
                  <ComposerPrimitive.Send asChild>
                    <Button size="icon" className="size-9 rounded-full md:size-8" data-track="chat.send" aria-label="发送" disabled={sending || typed.trim() === ''}>
                      <Send />
                    </Button>
                  </ComposerPrimitive.Send>
                </div>
              </ComposerPrimitive.Root>
    </>
  )
  const centered = messages.length === 0 && !!empty

  return (
    <AssistantRuntimeProvider runtime={runtime}>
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
            <div className="scrollbar-thin flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-10">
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
          {jump.visible && (
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 mx-auto flex w-full max-w-3xl justify-end bg-gradient-to-b from-background via-background/90 to-transparent px-3 pt-2 pb-3 md:px-6">
              <UnreadCapsule count={unread} loading={jump.loading} error={jump.error} onReveal={() => void jump.reveal()} />
            </div>
          )}
          <ThreadPrimitive.Viewport ref={viewport} className="scrollbar-thin relative min-h-0 flex-1 overflow-y-auto">
            {(messages.length > 0 || pending.items.length > 0) && (
              <div className="mx-auto w-full max-w-3xl px-4 pt-11 pb-4 md:px-6">
                <UnreadMarker.Provider value={{ anchor: anchorId, marked: jump.marked }}>
                  <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
                </UnreadMarker.Provider>
                {pending.items.map((item) => (
                  <div key={item.clientId} className="mb-6 flex flex-col items-end gap-1.5" data-pending={item.status}>
                    <div className="max-w-[85%] rounded-xl rounded-br-[4px] bg-secondary px-3.5 py-2 text-[0.94rem] leading-relaxed whitespace-pre-wrap">
                      {item.text}
                      {item.files.length > 0 && <span className="mt-1 block text-xs text-muted-foreground">{item.files.map((file) => file.name).join('、')}</span>}
                    </div>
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
            )}
            <ThreadPrimitive.ScrollToBottom asChild>
              <Button
                variant="outline"
                size="icon"
                className="sticky bottom-3 left-1/2 z-10 size-8 -translate-x-1/2 rounded-full shadow-sm disabled:invisible"
                aria-label="滚到底部"
              >
                <ArrowDown />
              </Button>
            </ThreadPrimitive.ScrollToBottom>
          </ThreadPrimitive.Viewport>

          <div className="mx-auto w-full max-w-3xl shrink-0 px-3 pb-3 md:px-6 md:pb-5">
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
    </AssistantRuntimeProvider>
  )
}

