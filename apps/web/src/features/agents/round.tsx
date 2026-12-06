import { CircleAlert, ArrowUpRight, ChevronDown, Download, FileText, ListTodo, MessageCircleQuestion, Paperclip, RotateCw } from '@/components/icons'
import { useState } from 'react'
import { Link } from 'react-router'

import { StepEyes } from '@/components/step-eyes'
import { AttachmentChip } from '@/features/chat/attachment-chip'
import { Markdown } from '@/features/markdown'
import { PageCard } from '@/features/pages/page-card'
import { formatBytes } from '@/lib/format'
import { splitParagraphs } from '@/lib/paragraphs'
import { cn } from '@/lib/utils'

import type { OpenedFile } from './file-panel'
import { failText, type Bubble, type PageRef, type Round } from './model'

function typeLabel(name: string, mime: string): string {
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]
  if (ext) return ext.toUpperCase()
  return mime.split('/').pop()?.toUpperCase() || '文件'
}

function BubbleView({
  bubble,
  live,
  onOpenPage,
  onOpenFile,
}: {
  bubble: Bubble
  live: boolean
  onOpenPage?: (page: PageRef) => void
  onOpenFile?: (file: OpenedFile) => void
}) {
  const [openAsk, setOpenAsk] = useState(false)
  if (bubble.kind === 'text') {
    const parts = splitParagraphs(bubble.text)
    return (
      <div className="flex max-w-[92%] flex-col gap-1 md:max-w-[85%]">
        {parts.map((part, index) => (
          <div key={index} className="rounded-xl rounded-bl-[6px] border bg-card px-3.5 py-2 text-[0.94rem] leading-relaxed">
            <Markdown className="md" mode={live ? 'streaming' : 'static'} isAnimating={live}>
              {part}
            </Markdown>
          </div>
        ))}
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
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <FileText className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{deliverable.name}</span>
          <span className="block text-[11px] text-muted-foreground">{typeLabel(deliverable.name, deliverable.mime)}
            {deliverable.size > 0 && <> · {formatBytes(deliverable.size)}</>}</span>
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
          <span className="block text-[11px] text-muted-foreground">{typeLabel(bubble.name, bubble.mime)}
            {bubble.size > 0 && <> · {formatBytes(bubble.size)}</>}</span>
        </span>
        <Download className="size-4 shrink-0 text-muted-foreground" />
      </button>
    )
  }
  if (bubble.kind === 'notice') {
    const body = bubble.refTaskId ? (
      <Link to={`/side/${bubble.refTaskId}`} className="underline-offset-2 hover:text-foreground hover:underline">
        {bubble.text}
      </Link>
    ) : (
      bubble.text
    )
    return (
      <div className="my-2 flex w-full items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        <span className="max-w-[85%] text-center">{body}</span>
        <span className="h-px flex-1 bg-border" />
      </div>
    )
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
          {bubble.answer && <p className="mt-1.5 text-xs text-muted-foreground">回答：{bubble.answer}</p>}
          {!bubble.answer && <p className="mt-1.5 text-xs text-muted-foreground">还没回答</p>}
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
  onOpenTask,
  onRetry,
  pet,
  taskId,
  unreadAnchor,
}: {
  round: Round
  live: boolean
  onOpenPage?: (page: PageRef) => void
  onOpenFile?: (file: OpenedFile) => void
  onOpenTask?: (taskId: string) => void
  onRetry?: (round: Round) => void
  pet?: { name: string; portrait: string | null } | null
  taskId?: string | null
  /** Set on the first round after the read boundary, for the jump to find. */
  unreadAnchor?: string
}) {
  const lastText = [...round.bubbles].reverse().findIndex((bubble) => bubble.kind === 'text')
  return (
    <section className="round mb-7 scroll-mt-14" data-round={round.id} data-unread-anchor={unreadAnchor}>
      {round.user && (
        <div className="flex flex-col items-end gap-1.5">
          {round.user.attachments.length > 0 && (
            <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
              {round.user.attachments.map((path) => (
                <AttachmentChip key={path} taskId={taskId ?? null} path={path} />
              ))}
            </div>
          )}
          <div className="max-w-[85%] rounded-xl rounded-br-[6px] bg-secondary px-3.5 py-2 text-[0.94rem] leading-relaxed whitespace-pre-wrap">
            {round.user.text}
          </div>
        </div>
      )}
      {round.status === 'failed' && (
        <div className="process-line my-2 max-w-md space-y-1 rounded-lg border border-destructive/20 bg-destructive/5 py-2 pr-2 pl-3">
          <div className="flex items-center gap-2 text-sm text-destructive">
            <CircleAlert className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{failText(round.category)}</span>
            {onRetry && (
              <button type="button" className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-destructive/25 bg-card px-2.5 text-xs text-foreground hover:bg-accent" onClick={() => onRetry(round)}>
                <RotateCw className="size-3" /> 重试
              </button>
            )}
          </div>
          {round.process && (round.process.steps.length > 0 || round.process.failed) && (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">详情</summary>
              <ul className="mt-1 space-y-0.5 border-l pl-3">
                {round.process.steps.filter((step) => step.key !== 'reasoning').map((step) => (
                  <li key={step.key}>{step.text}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {round.status === 'cancelled' && <p className="process-line my-2 text-xs text-muted-foreground">已停下</p>}
      <div className="mt-2 flex flex-col items-start gap-2">
        {live && round.status === 'running' && round.bubbles.length === 0 && (
          <div className="rounded-xl rounded-bl-[6px] border bg-card px-3.5 py-3 text-foreground/70">
            <StepEyes blink label="在想" />
          </div>
        )}
        {round.bubbles.map((bubble, index) => (
          <div key={`${round.id}-${index}`} className="w-full">
            <div className="min-w-0">
              <BubbleView
                bubble={bubble}
                live={live && index === lastText && bubble.kind === 'text'}
                {...(onOpenPage ? { onOpenPage } : {})}
                {...(onOpenFile ? { onOpenFile } : {})}
              />
            </div>
          </div>
        ))}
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
              <span className="block text-[11px] text-muted-foreground">派出去的任务</span>
            </span>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        ))}
      </div>
    </section>
  )
}
