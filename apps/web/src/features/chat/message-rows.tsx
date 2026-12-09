import type { MessageReactionView } from '@cellar/shared'
import { MessagePrimitive, useAuiState, type TextMessagePartProps, type ThreadMessageLike } from '@assistant-ui/react'
import { createContext, useContext, useId, useState, type ReactNode } from 'react'

import { FoldLong } from '@/features/agents/fold-long'
import { MoreHorizontal, MousePointerClick, Send } from '@/components/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Markdown } from '@/features/markdown'
import { useIsMobile } from '@/hooks/use-media'
import { pickLabel, type PreviewPick } from '@/lib/pick'

import { AttachmentChip } from './attachment-chip'
import { Bubble, BUBBLE_THEIRS, BUBBLE_MINE } from './bubble'
import { DATA_PARTS } from './data-parts'
import { ReactionBadges } from './reaction-badges'
import { WaterBubble, WaterRow } from './read-water'
import type { DeliveryState } from '@/features/agents/model'
import { ChannelMark, DeliveryLine } from '@/features/agents/round'
import { useTaskContext } from './task-context'
import { ToolLine } from './tool-line'
import { UnreadDivider } from './unread-jump'
import { cn } from '@/lib/utils'
import { TOP_MARGIN } from '@/components/page-header'

export const UnreadMarker = createContext<{ anchor: string | null; marked: boolean }>({ anchor: null, marked: false })
export const MessageFooter = createContext<((message: ThreadMessageLike) => ReactNode) | null>(null)

// One key per text part for the water. The instance id stays put while the
// text streams; a text-derived key would restart the water every chunk.
export function MarkdownText({ text, status }: TextMessagePartProps) {
  const id = useAuiState((state) => state.message.id)
  const seq = useAuiState((state) => (state.message.metadata as { custom?: { seq?: unknown } } | undefined)?.custom?.seq)
  const waterKey = `${id}:${useId()}`
  if (text.trim() === '') return null
  return (
    <WaterBubble waterKey={waterKey} off={status.type === 'running'} seq={typeof seq === 'number' ? seq : undefined} copy={text} className={cn(BUBBLE_THEIRS, 'max-w-[92%] md:max-w-[85%]')}>
      <Markdown className="md" isAnimating={status.type === 'running'} mode={status.type === 'running' ? 'streaming' : 'static'}>
        {text}
      </Markdown>
    </WaterBubble>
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
    // A running tool, live reasoning row, or live process block already shows its own spinner.
    const hasLiveRow = s.message.content.some(
      (part) => part.type === 'data' && (part.name === 'process' || (part.name === 'reasoning' && !(part.data as { done?: boolean } | undefined)?.done)),
    )
    if (hasLiveRow) return false
    if (last.type === 'tool-call') return last.result !== undefined
    return last.type !== 'text'
  })
  if (!show) return null
  return (
    <div data-thinking-indicator className="mt-2 flex items-center gap-2 px-2 text-[13px] text-muted-foreground">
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

export function AssistantMessage() {
  const footer = useContext(MessageFooter)
  const isLast = useAuiState((state) => state.thread.messages.at(-1)?.id === state.message.id)
  const message = useAuiState((state) => state.message)
  const { anchor: unreadAnchor, marked: unreadMarked } = useContext(UnreadMarker)
  const custom = useAuiState((state) => (state.message.metadata as { custom?: { messageIds?: unknown } } | undefined)?.custom)
  const id = useAuiState((state) => state.message.id)
  const seq = useAuiState((state) => (state.message.metadata as { custom?: { seq?: unknown } } | undefined)?.custom?.seq)
  const channel = useAuiState((state) => (state.message.metadata as { custom?: { channel?: unknown } } | undefined)?.custom?.channel)
  const delivery = useAuiState((state) => (state.message.metadata as { custom?: { delivery?: unknown } } | undefined)?.custom?.delivery) as DeliveryState | undefined
  const roundId = useAuiState((state) => (state.message.metadata as { custom?: { roundId?: unknown } } | undefined)?.custom?.roundId)
  const { retryDelivery } = useTaskContext()
  const anchor = unreadAnchor !== null && Array.isArray(custom?.messageIds) && custom.messageIds.includes(unreadAnchor)
  return (
    <>
      {anchor && unreadMarked && <UnreadDivider />}
      <div className={TOP_MARGIN} data-row-id={id} data-seq={typeof seq === 'number' ? seq : undefined} {...(anchor ? { 'data-unread-anchor': unreadAnchor } : {})}>
        <MessagePrimitive.Root className="group relative mb-6 md:mb-3">
          <div className="min-w-0">
            {message.content.some((part) => part.type === 'text') ? (
              <MessagePrimitive.Parts components={PART_COMPONENTS} />
            ) : (
              <WaterRow waterKey={id} off={message.status?.type === 'running'} seq={typeof seq === 'number' ? seq : undefined}>
                <MessagePrimitive.Parts components={PART_COMPONENTS} />
              </WaterRow>
            )}
            {typeof channel === 'string' && channel !== '' && !delivery && <ChannelMark channel={channel} className="mt-1" />}
            {delivery && <DeliveryLine delivery={delivery} {...(typeof roundId === 'string' ? { onRetry: () => void retryDelivery(roundId) } : {})} />}
            <Thinking />
            <SendToMain />
            {isLast && footer && footer(message)}
          </div>
        </MessagePrimitive.Root>
      </div>
    </>
  )
}

export function UserMessage() {
  const { taskId } = useTaskContext()
  const rowId = useAuiState((s) => s.message.id)
  const seq = useAuiState((s) => (s.message.metadata as { custom?: { seq?: unknown } } | undefined)?.custom?.seq)
  const read = useAuiState((s) => (s.message.metadata as { custom?: { read?: unknown } } | undefined)?.custom?.read === true)
  const at = useAuiState((s) => s.message.createdAt?.toISOString() ?? null)
  const text = useAuiState((s) => s.message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''))
  const attachments = useAuiState((s) => {
    const custom = (s.message.metadata as { custom?: { attachments?: unknown } } | undefined)?.custom
    return Array.isArray(custom?.attachments) ? (custom.attachments as string[]) : []
  })
  const picks = useAuiState((s) => {
    const custom = (s.message.metadata as { custom?: { picks?: unknown } } | undefined)?.custom
    return Array.isArray(custom?.picks) ? (custom.picks as PreviewPick[]) : []
  })
  const reactions = useAuiState((s) => {
    const custom = (s.message.metadata as { custom?: { reactions?: unknown } } | undefined)?.custom
    return Array.isArray(custom?.reactions) ? (custom.reactions as MessageReactionView[]) : []
  })
  const channel = useAuiState((s) => {
    const custom = (s.message.metadata as { custom?: { originChannel?: unknown } } | undefined)?.custom
    return typeof custom?.originChannel === 'string' ? custom.originChannel : ''
  })
  return (
    <MessagePrimitive.Root className="mb-6 flex flex-col items-end gap-1.5 md:mb-3" data-row-id={rowId} data-seq={typeof seq === 'number' ? seq : undefined}>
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
      <Bubble at={at} delivery={read ? 'read' : 'delivered'} copy={text} className={cn(BUBBLE_MINE, 'max-w-[85%] whitespace-pre-wrap')}>
        <FoldLong>{text}</FoldLong>
      </Bubble>
      <ReactionBadges reactions={reactions} />
      {channel !== '' && <ChannelMark channel={channel} />}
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
