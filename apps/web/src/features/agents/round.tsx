import { OwnerAskCard } from './owner-ask-card'
import { CircleAlert, ArrowUpRight, Pause, ChevronDown, Download, FileText, ImageOff, ListTodo, LoaderCircle, MessageCircleQuestion, Paperclip, RotateCw } from '@/components/icons'
import { PlatformIcon } from '@/components/platform-icons'
import { deliverableUrl } from '@/lib/deliverable-url'
import { useState } from 'react'
import { Link } from 'react-router'

import { Spinner } from '@/components/ui/spinner'
import { ImageViewer } from '@/features/chat/image-viewer'
import { AttachmentChip } from '@/features/chat/attachment-chip'
import { ImageMessage, isImageOnly } from '@/features/chat/image-message'
import { Bubble, BUBBLE_THEIRS, BUBBLE_MINE } from '@/features/chat/bubble'
import { ReactionBadges } from '@/features/chat/reaction-badges'
import { PlatformsCard, QuickReplies, QuietCard } from '@/features/chat/onboarding-cards'
import { Markdown } from '@/features/markdown'
import { PageCard } from '@/features/pages/page-card'
import { ErrorDetails } from '@/components/error-state'
import { formatBytes } from '@/lib/format'
import { WaterBubble, WaterRow } from '@/features/chat/read-water'
import { chatPieces } from '@/lib/paragraphs'

import { cn } from '@/lib/utils'
import { stripCitations } from '@/lib/thread-messages'

import type { OpenedFile } from './file-panel'
import { FoldLong } from './fold-long'
import { ReportLink } from './report-link'
import { RoundProcess } from './round-process'
import { failDetail, failText, retryAdvice, type Bubble as BubbleData, type DeliveryState, type PageRef, type Round } from './model'

const CHANNEL_NAMES: Record<string, string> = { wechat: '微信', wecom: '企业微信', feishu: '飞书', dingtalk: '钉钉' }
const CHANNEL_CATS: Record<string, string> = {
  window_closed: '超过一天没互动，暂时发不出去；对方回一句后再发。',
  rejected: '对面拒收了；过一会儿或回一句后再发。',
  limited: '对面暂时限制了发送，可能条数满了或发太快；过一会儿再发。',
  send_timeout: '发送超时，可能已经送到；先确认再重发。',
  session_expired: '会话过期了；先在对面回一句话。',
  context_expired: '会话过期了；先在对面回一句话。',
  token_invalid: '登录过期了；重新扫码绑定。',
  not_linked: '连接不在了或换了账号；重新绑定后再发。',
  connect_failed: '连不上；检查网络或代理，稍后再试。',
  egress_blocked: '出网代理拦住了；检查代理。',
  upstream_error: '对面出错了；过一会儿再试。',
  rate_limited: '对面限流了；过一会儿再发。',
  restart_unknown: '发送中断，不确定对方收没收到；先确认再重发。',
  credentials: '平台凭据不对；管理员要看一下。',
  quota: '平台额度用完了。',
  kicked: '连接被别处顶掉了；管理员重连。',
  unconfigured: '管理员还没开通。',
  invalid_input: '内容格式不对或文件太大。',
  unknown_channel: '渠道不认识。',
  internal_error: '发送出错了；过一会儿再试。',
}
function channelName(channel: string): string { return CHANNEL_NAMES[channel] ?? channel }

export function ChannelMark({ channel, className }: { channel: string; className?: string }) {
  return (
    <span className={cn('flex items-center gap-1 text-[11px] text-muted-foreground', className)}>
      <PlatformIcon id={channel} className="size-3.5" /> {channelName(channel)}
    </span>
  )
}

const UNSURE_CATS: Record<string, true> = { send_timeout: true, restart_unknown: true }

export function DeliveryLine({ delivery, onRetry }: { delivery: DeliveryState; onRetry?: () => void }) {
  const name = channelName(delivery.channel)
  const failed = delivery.status === 'failed'
  const category = delivery.category ?? ''
  const unsure = failed && (UNSURE_CATS[category] === true || !(category in CHANNEL_CATS))
  const human = failed ? (CHANNEL_CATS[category] ?? '发送结果不确定，请确认后再试。') : ''
  const text = delivery.status === 'sent'
    ? `已送到${name}`
    : delivery.status === 'sending'
      ? `正在发到${name}`
      : delivery.status === 'queued'
        ? `在等发给${name}`
        : `${unsure ? '不确定是否送到' : '没送到'}${name} · ${human}${delivery.sent > 0 ? `（已发 ${delivery.sent}/${delivery.total} 段）` : ''}`
  const attempted = delivery.lastAttemptAt ? new Date(delivery.lastAttemptAt).toLocaleString('zh-CN', { hour12: false }) : '不确定'
  const line = (
    <>
      <PlatformIcon id={delivery.channel} className="mt-[3px] size-3.5 shrink-0" />
      <span className="min-w-0">{text}</span>
    </>
  )
  return (
    <div className="flex items-start gap-2 text-[11px] text-muted-foreground" data-status={delivery.status} data-category={category}>
      {failed ? (
        <details className="min-w-0">
          <summary className="flex cursor-pointer list-none items-start gap-1.5 marker:hidden [&::before]:mt-[3px] [&::before]:shrink-0">{line}</summary>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 pl-5">
            <dt className="whitespace-nowrap">错误码</dt><dd>{(delivery.code ?? category) || '无'}</dd>
            <dt className="whitespace-nowrap">最后尝试</dt><dd>{attempted}</dd>
            <dt className="whitespace-nowrap">尝试次数</dt><dd>{delivery.attempts ?? 0}</dd>
          </dl>
        </details>
      ) : (
        <span className="flex min-w-0 items-start gap-1.5">{line}</span>
      )}
      {failed && !unsure && delivery.canRetry !== false && onRetry && (
        <button type="button" className="flex h-5 shrink-0 items-center gap-1 rounded-full border bg-card px-2 text-foreground hover:bg-accent" onClick={onRetry}>
          <RotateCw className="size-3" /> 重发{delivery.sent > 0 ? '剩余' : ''}
        </button>
      )}
    </div>
  )
}
function resumeAt(error: string | null | undefined): string {
  const iso = error?.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)?.[0]
  if (!iso) return ''
  return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

function typeLabel(name: string, mime: string): string {
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]
  if (ext) return ext.toUpperCase()
  return mime.split('/').pop()?.toUpperCase() || '文件'
}

/** A piece that picks up mid-sentence, where a tool call cut the one before it. */
const CONTINUES = /^[，。！？、；：,.!?;:）)」』”’]/u

/**
 * A reply said in pieces around tool calls is still one reply. The pieces
 * are stored apart, and the live stream and the history both hand them over
 * apart, so they are joined here, where both end up.
 */
export function joinText(bubbles: BubbleData[]): { bubble: BubbleData; joined: boolean }[] {
  const out: { bubble: BubbleData; joined: boolean }[] = []
  for (const bubble of bubbles) {
    const last = out.at(-1)
    if (bubble.kind === 'text' && last?.bubble.kind === 'text' && bubble.channel === undefined && last.bubble.channel === undefined && !bubble.delivery && !last.bubble.delivery) {
      const text = last.bubble.text + (CONTINUES.test(bubble.text) ? '' : '\n\n') + bubble.text
      out[out.length - 1] = { bubble: { ...last.bubble, text }, joined: true }
    } else out.push({ bubble, joined: false })
  }
  return out
}

function BubbleView({
  bubble,
  waterKey,
  seq,
  live,
  whole,
  at,
  onOpenPage,
  onOpenFile,
  onSend = async () => undefined,
}: {
  bubble: BubbleData
  live: boolean
  /** Joined from pieces: it stays one bubble. */
  whole: boolean
  /** When the reply was finished; only its last piece of text carries it. */
  at?: string | null | undefined
  /** Unique key for the water attributes. */
  waterKey: string
  /** Message seq; undefined on rounds without one. */
  seq?: number
  onOpenPage?: (page: PageRef) => void
  onOpenFile?: (file: OpenedFile) => void
  onSend?: (text: string) => Promise<void>
}) {
  const [openAsk, setOpenAsk] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  if (bubble.kind === 'text') {
    const shown = stripCitations(bubble.text)
    // While it is being written a reply is one bubble: a half-arrived heading
    // or list would be cut into bubbles and joined again a moment later.
    const parts = live || whole ? [shown] : chatPieces(shown)
    return (
      <div className="flex max-w-[92%] min-w-0 flex-col gap-1 md:max-w-[85%]">
        {parts.map((part, index) => (
          <WaterBubble
            key={index}
            waterKey={`${waterKey}-${index}`}
            seq={seq}
            copy={part}
            at={index === parts.length - 1 ? at : null}
            className={BUBBLE_THEIRS}
          >
            <FoldLong hold={live}>
              <Markdown className="md" mode={live ? 'streaming' : 'static'} isAnimating={live}>
                {part}
              </Markdown>
            </FoldLong>
          </WaterBubble>

        ))}
        {bubble.card?.kind === 'quick' && <QuickReplies items={bubble.card.items} expired={bubble.expired} onSend={onSend} />}
      </div>
    )
  }
  if (bubble.kind === 'image') {
    const missing = Math.max(0, bubble.count - bubble.images.length)
    const position = bubble.position ?? 1
    const status = bubble.status === 'running' ? `正在画第 ${(bubble.done ?? 0) + 1}/${bubble.count} 张` : position > 1 ? `排队第 ${position} 位` : '马上开始'
    return (
      <div className="my-1.5 w-full max-w-md space-y-1.5">
        {(bubble.images.length > 0 || (missing > 0 && bubble.status !== 'failed')) && (
          <div className={cn('grid gap-1.5', bubble.count > 1 && 'grid-cols-2')}>
            {bubble.images.map((image, index) => (
              <button
                key={image.id}
                type="button"
                onClick={() => setViewing(index)}
                className="relative overflow-hidden rounded-lg border bg-muted/40"
              >
                <img src={deliverableUrl(image)} alt={image.name} loading="lazy" className="max-h-56 w-full object-contain" />
                {bubble.images.length > 1 && <span className="absolute right-1.5 top-1.5 rounded bg-background/85 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">{index + 1}/{bubble.images.length}</span>}
              </button>
            ))}
            {missing > 0 && bubble.status !== 'failed' && Array.from({ length: missing }, (_, index) => (
              <div key={`wait-${index}`} className="grid aspect-square place-items-center rounded-lg border border-dashed bg-muted/30">
                <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
              </div>
            ))}
          </div>
        )}
        {viewing !== null && <ImageViewer images={bubble.images} start={viewing} onClose={() => setViewing(null)} />}
        {bubble.status === 'failed' && (
          <p className="flex items-start gap-1.5 text-xs">
            <ImageOff className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            <span className="min-w-0">{bubble.error ?? '没画出来'}</span>
          </p>
        )}
        {(bubble.status !== 'failed' && missing > 0) && <p className="text-xs text-muted-foreground">{status}</p>}
      </div>
    )
  }
  if (bubble.kind === 'page') {
    return <PageCard page={bubble.page} onOpen={onOpenPage ? () => onOpenPage(bubble.page) : undefined} />
  }
  if (bubble.kind === 'deliverable') {
    const page = bubble.page
    if (page) return <PageCard page={page} onOpen={onOpenPage ? () => onOpenPage(page) : undefined} />
    const { deliverable } = bubble
    return (
      <button
        type="button"
        onClick={() =>
          onOpenFile?.({
            name: deliverable.name,
            size: deliverable.size,
            mime: deliverable.mime,
            ...(deliverable.id ? { deliverableId: deliverable.id } : {}),
          })
        }
        className="flex w-full max-w-md items-center gap-3 rounded-lg border bg-card p-2.5 pr-3 text-left transition-colors hover:border-ring/50"
        data-kind="deliverable"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <FileText className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{deliverable.name}</span>
          <span className="flex gap-1 text-[11px] text-muted-foreground">
            <span className="min-w-0 truncate">{typeLabel(deliverable.name, deliverable.mime)}</span>
            {deliverable.size > 0 && <span className="shrink-0">· {formatBytes(deliverable.size)}</span>}
          </span>
        </span>
      </button>
    )
  }
  if (bubble.kind === 'file') {
    return (
      <button
        type="button"
        onClick={() => onOpenFile?.({ name: bubble.name, size: bubble.size, mime: bubble.mime, path: bubble.path })}
        className="flex w-full max-w-md items-center gap-3 rounded-lg border bg-card p-2.5 pr-3 text-left transition-colors hover:border-ring/50"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Paperclip className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{bubble.name}</span>
          <span className="flex gap-1 text-[11px] text-muted-foreground">
            <span className="min-w-0 truncate">{typeLabel(bubble.name, bubble.mime)}</span>
            {bubble.size > 0 && <span className="shrink-0">· {formatBytes(bubble.size)}</span>}
          </span>
        </span>
        <Download className="size-4 shrink-0 text-muted-foreground" />
      </button>
    )
  }
  if (bubble.kind === 'owner_ask') {
    return (
      <div className="my-1.5 max-w-md">
        <p className="mb-1 text-xs text-muted-foreground">{bubble.question}</p>
        <OwnerAskCard requestId={bubble.requestId} {...(bubble.id ? { bubbleId: bubble.id } : {})} />
      </div>
    )
  }
  if (bubble.kind === 'notice') {
    const body = bubble.href ? (
      <Link to={bubble.href} className="underline underline-offset-2 hover:text-foreground">
        {bubble.text}
      </Link>
    ) : bubble.refTaskId ? (
      <Link to={`/side/${bubble.refTaskId}`} className="underline-offset-2 hover:text-foreground hover:underline">
        {bubble.text}
      </Link>
    ) : (
      bubble.text
    )
    return (
      <div className={cn('my-2 flex w-full items-center gap-3 text-xs', bubble.tone === 'warn' ? 'text-warn' : 'text-muted-foreground')}>
        <span className="h-px flex-1 bg-border" />
        <span className="max-w-[85%] min-w-0 text-center">{body}</span>
        <span className="h-px flex-1 bg-border" />
      </div>
    )
  }
  if (bubble.kind === 'ask' && bubble.card) {
    if (bubble.card.kind === 'platforms') return <PlatformsCard card={bubble.card} />
    if (bubble.card.kind === 'quiet') return <QuietCard card={bubble.card} />
    return <QuickReplies items={bubble.card.items} expired={bubble.expired} onSend={onSend} />
  }
  // ask keeps a record in the stream; the live dock is above the composer.
  return (
    <div className="my-1.5 max-w-md">
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground hover:bg-muted/60"
        aria-expanded={openAsk}
        onClick={() => setOpenAsk((value) => !value)}
      >
        <MessageCircleQuestion className="size-3.5 shrink-0 text-warn" />
        <span className="min-w-0 flex-1 truncate">{bubble.question}</span>
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', openAsk && 'rotate-180')} />
      </button>
      {openAsk && (
        <div className="mt-1 ml-5 border-l pl-3 text-sm">
          <p className="whitespace-pre-wrap">{bubble.question}</p>
          {bubble.kind === 'ask' && bubble.answer && <p className="mt-1.5 text-xs text-muted-foreground">回答：{bubble.answer}</p>}
          {bubble.kind === 'ask' && !bubble.answer && <p className="mt-1.5 text-xs text-muted-foreground">还没回答</p>}
        </div>
      )}
    </div>
  )
}

/** One user sentence, its folded process, then what the pet sent back. */
export function RoundBlock({
  round,
  live,
  onOpenPage,
  onOpenFile,
  onSend = async () => undefined,
  onOpenTask,
  onRetry,
  onRetryDelivery,
  previous,
  pet,
  taskId,
  unreadAnchor,
  seq,
}: {
  round: Round
  live: boolean
  onOpenPage?: (page: PageRef) => void
  onOpenFile?: (file: OpenedFile) => void
  onSend?: (text: string) => Promise<void>
  onOpenTask?: (taskId: string) => void
  onRetry?: (round: Round) => void
  onRetryDelivery?: (roundId: string) => void
  /** The round before this one; a failure that repeats it stops offering retry. */
  previous?: Round | null
  pet?: { name: string; portrait: string | null } | null
  taskId?: string | null
  /** Set on the first round after the read boundary, for the jump to find. */
  unreadAnchor?: string
  /** Highest message seq in this round, for read confirmation. */
  seq?: number
}) {
  const bubbles = joinText(round.bubbles)
  const lastText = bubbles.findLastIndex(({ bubble }) => bubble.kind === 'text')
  const imageOnly = Boolean(round.user && isImageOnly(round.user.text, round.user.attachments))
  const stepLimit = round.category === 'step_limit'
  const quota = round.category === 'quota_exceeded'
  const advice = retryAdvice(round, previous)
  return (
    <section className="round mb-6 scroll-mt-14 md:mb-8" data-round={round.id} data-seq={seq} data-unread-anchor={unreadAnchor}>
      {round.user && (
        <div className="flex flex-col items-end gap-1.5">
          {imageOnly ? (
            <ImageMessage taskId={taskId ?? null} paths={round.user.attachments} at={round.user.at} delivery={round.user.read ? 'read' : 'delivered'} className="max-w-[85%]" />
          ) : (
            <>
              {round.user.attachments.length > 0 && (
                <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
                  {round.user.attachments.map((path) => (
                    <AttachmentChip key={path} taskId={taskId ?? null} path={path} />
                  ))}
                </div>
              )}
              <Bubble at={round.user.at} delivery={round.user.read ? 'read' : 'delivered'} copy={round.user.text} className={cn(BUBBLE_MINE, 'max-w-[85%] whitespace-pre-wrap')}>
                <FoldLong>{round.user.text}</FoldLong>
              </Bubble>
            </>
          )}
          <ReactionBadges reactions={round.user.reactions} />
          {round.user.originChannel && <ChannelMark channel={round.user.originChannel} />}
        </div>
      )}
      {round.status === 'failed' && (
        <div data-tone={stepLimit ? 'neutral' : quota ? 'limit' : 'danger'} className={cn('process-line my-2 max-w-md space-y-1 rounded-lg border py-2 pr-2 pl-3', stepLimit ? 'bg-muted/40' : 'border-destructive/20 bg-destructive/5')}>
          <div className={cn('flex items-center gap-2 text-sm', stepLimit ? 'text-muted-foreground' : 'text-destructive')}>
            {stepLimit ? <Pause className="size-4 shrink-0" /> : <CircleAlert className="size-4 shrink-0" />}
            <span className="min-w-0 flex-1">
              {failText(round.category)}
              {quota && resumeAt(round.error) && <span className="block text-xs">{resumeAt(round.error)} 恢复</span>}
            </span>
            {onRetry && advice.retry && (
              <button type="button" data-track="round.retry" className={cn('flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border bg-card px-2.5 text-xs text-foreground hover:bg-accent', stepLimit ? 'border-border' : 'border-destructive/25')} onClick={() => onRetry(round)}>
                <RotateCw className="size-3" /> 继续原任务
              </button>
            )}
            {advice.hint && <ReportLink />}
            {quota && (
              <Link to="/settings/quota" className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-destructive/25 bg-card px-2.5 text-xs text-foreground hover:bg-accent">
                <ArrowUpRight className="size-3" /> 调高上限
              </Link>
            )}
          </div>
          {advice.hint && <p className="text-xs text-muted-foreground">{advice.hint}</p>}
          <ErrorDetails detail={failDetail(round)} />
        </div>
      )}
      {round.status === 'cancelled' && (
        <div className="my-2 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="flex-1">已停下</span>
          {onRetry && (
            <button type="button" className="flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs text-foreground hover:bg-accent" onClick={() => onRetry(round)}>
              <RotateCw className="size-3" /> 接着做
            </button>
          )}
        </div>
      )}
      <RoundProcess taskId={taskId ?? null} round={round} />
      <div className="mt-2 flex flex-col items-start gap-2">
        {live && round.status === 'running' && bubbles.length === 0 && (
          <div role="status" className="flex items-center gap-2 rounded-xl rounded-bl-[6px] bg-bubble px-3 py-2.5 text-[15px] text-foreground/70">
            <Spinner aria-hidden role="presentation" className="text-seal" /> 在想
          </div>
        )}
        {bubbles.map(({ bubble, joined }, index) => {
          const key = `${round.id}-${index}`
          // A card has no bubble to carry the water, so its row does.
          const children = (
            <div className="min-w-0">
                <BubbleView
                  bubble={bubble}
                  live={live && index === lastText && bubble.kind === 'text'}
                  whole={joined}
                  at={!live && index === lastText ? round.finishedAt : null}
                  onSend={onSend}
                  waterKey={key}
                  seq={round.seq}
                  {...(onOpenPage ? { onOpenPage } : {})}
                  {...(onOpenFile ? { onOpenFile } : {})}
                />
                {bubble.channel && !bubble.delivery && <ChannelMark channel={bubble.channel} className="mt-1" />}
                {(bubble.delivery ?? (index === lastText ? round.delivery : undefined)) && (
                  <DeliveryLine
                    delivery={(bubble.delivery ?? round.delivery)!}
                    {...(onRetryDelivery && (bubble.delivery ?? round.delivery)?.canRetry !== false ? { onRetry: () => onRetryDelivery(round.id) } : {})}
                  />
                )}
            </div>
          )
          return (
            <div key={key} className="w-full">
              {bubble.kind === 'text' ? children : <WaterRow waterKey={key} seq={round.seq}>{children}</WaterRow>}
            </div>
          )
        })}
        {round.tasks.map((task) => (
          <Link
            key={task.id}
            to={`/t/${task.id}`}
            onClick={() => onOpenTask?.(task.id)}
            className="flex w-full max-w-md items-center gap-3 rounded-lg border bg-card p-2.5 pr-3 transition-colors hover:border-ring/50"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
              <ListTodo className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{task.title}</span>
              <span className="block truncate text-[11px] text-muted-foreground">派出去的事</span>
            </span>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        ))}
      </div>
    </section>
  )
}
