import type { DataMessagePartProps } from '@assistant-ui/react'
import { ChevronDown, CircleCheck, Download, Eye, FileArchive, FolderPlus, FileCode, FileImage, FileSpreadsheet, FileText, Globe, MessageCircleQuestion, Server } from '@/components/icons'
import { useContext, useState } from 'react'
import { toast } from 'sonner'
import { Markdown } from '@/features/markdown'

import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { describeCategory } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { directDownload } from '@/lib/direct'
import { previewSrc, usePreviewOrigin } from '@/lib/preview'
import type { AnswerSource } from '@/lib/thread-messages'
import type { TurnPart } from '@/lib/task-view'
import type { Deliverable } from '@/lib/types'
import { cn } from '@/lib/utils'

import { PlanCard } from './plan-card'
import { TaskContext, useTaskContext } from './task-context'
import { ProcessPart, ReasoningPart } from './process-group'

type PartOf<K extends TurnPart['kind']> = Extract<TurnPart, { kind: K }>

function partData<K extends TurnPart['kind']>(props: DataMessagePartProps): PartOf<K> {
  return props.data as PartOf<K>
}

export function PlanPart() {
  const { view } = useTaskContext()
  return <PlanCard steps={view.plan} />
}

export function StepPart(props: DataMessagePartProps) {
  const { view } = useTaskContext()
  const part = partData<'step'>(props)
  const index = view.plan.findIndex((s) => s.id === part.stepId)
  return (
    <div className="mt-4 mb-1.5 flex items-center gap-2 text-xs">
      <span className="font-mono text-muted-foreground">{index >= 0 ? String(index + 1).padStart(2, '0') : '··'}</span>
      <span className="font-medium text-foreground">{part.title}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

export function AskPart(props: DataMessagePartProps) {
  const { view, replaying } = useTaskContext()
  const part = partData<'ask'>(props)
  const [open, setOpen] = useState(false)
  const current = view.ask?.questionId === part.questionId
  const turnIndex = view.turns.findIndex((turn) => turn.parts.some((item) => item.kind === 'ask' && item.questionId === part.questionId))
  // The next user message is the answer (picks stripped from its text).
  const answer = turnIndex >= 0 ? view.turns[turnIndex + 1]?.user?.text : undefined
  const answered = !current || answer !== undefined || view.ask?.answered === true
  const waiting = current && !answered && view.status === 'waiting_user' && !replaying

  return (
    <div className="my-1.5">
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/60"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <MessageCircleQuestion className="size-3.5 shrink-0 text-warn" />
        <span className="min-w-0 flex-1 truncate">{answer ? `已回答：${answer}` : part.question}</span>
        <span className="shrink-0">{waiting ? '等待回答' : '已回答'}</span>
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-1 ml-7 border-l pl-3 text-sm">
          <Markdown mode="static" className="md">
            {part.question}
          </Markdown>
          {answer && <p className="mt-1.5 text-xs text-muted-foreground">回答：{answer}</p>}
        </div>
      )}
    </div>
  )
}

/**
 * The agent sometimes names a deliverable "result.md（说明）", so look for the
 * extension before any trailing note instead of only at the very end.
 */
function extensionOf(name: string): string {
  const base = name.split('/').pop() ?? name
  return /\.([A-Za-z0-9]{1,6})(?=$|[\s（(【\[])/.exec(base)?.[1]?.toLowerCase() ?? ''
}

function fileIcon(name: string, mime: string) {
  const ext = extensionOf(name)
  if (mime.startsWith('image/') || /^(png|jpe?g|gif|webp|svg)$/.test(ext)) return FileImage
  if (/^(csv|xlsx?|tsv)$/.test(ext) || mime.includes('sheet')) return FileSpreadsheet
  if (/^(zip|tar|gz|tgz)$/.test(ext)) return FileArchive
  if (/^(html?|js|ts|tsx|py|json|css|sh)$/.test(ext)) return FileCode
  return FileText
}

function typeLabel(name: string, mime: string): string {
  const ext = extensionOf(name).toUpperCase()
  if (ext) return ext
  return mime && mime !== 'application/octet-stream' ? (mime.split('/').pop()?.toUpperCase() ?? '文件') : '文件'
}

export function deliverableUrl(deliverable: Deliverable, token?: string): string {
  const id = deliverable.id ?? deliverable.deliverableId ?? ''
  return `/api/deliverables/id/${encodeURIComponent(id)}/download${token ? `?token=${encodeURIComponent(token)}` : ''}`
}

const PICTURE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'])

export function DeliverableTile({ deliverable, token, onPreview, onSave }: { deliverable: Deliverable; token?: string; onPreview?: () => void; onSave?: () => void }) {
  const taskId = useContext(TaskContext)?.taskId ?? null
  const Icon = fileIcon(deliverable.name || deliverable.path, deliverable.mime)
  const [thumbFailed, setThumbFailed] = useState(false)
  const picture =
    !thumbFailed && (deliverable.mime?.startsWith('image/') || PICTURE.has(extensionOf(deliverable.name || deliverable.path) || extensionOf(deliverable.path)))
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      {/* Charts and screenshots are the result itself: show them, not just a file name. */}
      {picture && (
        <button type="button" className="block w-full border-b bg-muted/40 disabled:cursor-default" onClick={onPreview} disabled={!onPreview}>
          <img
            src={deliverableUrl(deliverable, token)}
            alt={deliverable.name}
            loading="lazy"
            className="mx-auto max-h-64 object-contain"
            onError={() => setThumbFailed(true)}
          />
        </button>
      )}
      <div className="flex items-center gap-3 p-2.5 pr-2">
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Icon className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{deliverable.name}</span>
          <span className="block font-mono text-[11px] text-muted-foreground">
            {typeLabel(deliverable.name || deliverable.path, deliverable.mime)} · {formatBytes(deliverable.size)}
          </span>
        </span>
        {onPreview && (
          <Button variant="ghost" size="icon" className="size-8" onClick={onPreview} aria-label="预览">
            <Eye />
          </Button>
        )}
        {onSave && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" onClick={onSave} aria-label="存到项目资料">
                <FolderPlus />
              </Button>
            </TooltipTrigger>
            <TooltipContent>存到项目资料</TooltipContent>
          </Tooltip>
        )}
        <Button variant="outline" size="icon" className="size-8" asChild>
          <a
            href={deliverableUrl(deliverable, token)}
            download={deliverable.name}
            aria-label="下载"
            onClick={(event) => {
              event.preventDefault()
              const url = deliverableUrl(deliverable, token)
              // Share links carry their own token and the viewer may not be able
              // to mint a task ticket; only plain workspace tiles use the lane.
              const target = taskId && !token ? directDownload(url, taskId) : Promise.resolve(url)
              if (!taskId && !token) toast.error('这个交付物没有任务编号，已改走主站下载')
              void target.then((href) => {
                const link = document.createElement('a')
                link.href = href
                link.download = deliverable.name
                link.click()
              })
            }}
          >
            <Download />
          </a>
        </Button>
      </div>
    </div>
  )
}

export function DeliverablePart(props: DataMessagePartProps) {
  const { openSurface, canSaveToProject, saveToProject } = useTaskContext()
  const part = partData<'deliverable'>(props)
  const deliverableId = part.deliverable.id ?? part.deliverable.deliverableId
  return (
    <div className="my-2 max-w-md">
      <DeliverableTile
        deliverable={part.deliverable}
        onPreview={() => openSurface('files', part.deliverable.path)}
        {...(canSaveToProject && deliverableId ? { onSave: () => void saveToProject(deliverableId) } : {})}
      />
    </div>
  )
}

export function PreviewPart(props: DataMessagePartProps) {
  const { openSurface, mintPreview, replaying } = useTaskContext()
  const part = partData<'preview'>(props)
  const origin = usePreviewOrigin()
  const [busy, setBusy] = useState(false)
  const expired = part.expiresAt > 0 && part.expiresAt * (part.expiresAt < 1e12 ? 1000 : 1) < Date.now()
  return (
    <div className="my-2 flex max-w-md items-center gap-3 rounded-lg border bg-card p-2.5 pr-2">
      <span className="grid size-10 shrink-0 place-items-center rounded-md bg-info/10 text-info">
        <Globe className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">网页预览</span>
        <span className="block truncate font-mono text-[11px] text-muted-foreground">{part.path || part.url}</span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy || replaying}
        onClick={async () => {
          if (!expired) {
            openSurface('preview')
            return
          }
          // The link expired while the task sat idle: re-mint on open, the new
          // preview event replaces this card.
          setBusy(true)
          const fresh = await mintPreview()
          setBusy(false)
          if (fresh) openSurface('preview')
        }}
      >
        {busy ? <Spinner /> : <Eye />} 查看
      </Button>
      <Button variant="outline" size="icon" className="size-8" asChild>
        <a
          href={previewSrc(part.url, origin)}
          target="_blank"
          rel="noreferrer"
          aria-label="新窗口打开"
          onClick={(event) => {
            if (!expired) return
            event.preventDefault()
            setBusy(true)
            void mintPreview().finally(() => setBusy(false))
          }}
        >
          <Globe />
        </a>
      </Button>
    </div>
  )
}

export function ErrorPart(props: DataMessagePartProps) {
  const part = partData<'error'>(props)
  const copy = describeCategory(part.category, part.message)
  return (
    <div className="my-3 space-y-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5">
      <p className="text-sm font-medium text-destructive">{copy.title}</p>
      <p className="text-sm text-muted-foreground">{copy.hint}</p>
      <ErrorDetails detail={copy.detail} />
    </div>
  )
}

const TIER_COPY: Record<string, string> = {
  L0: '轻量环境',
  L1: '容器',
  L2: '虚拟机',
}

export function SandboxPart(props: DataMessagePartProps) {
  const part = partData<'sandbox'>(props)
  return (
    <div className="my-1 flex items-center gap-2 px-2 font-mono text-[11px] text-muted-foreground">
      <Server className="size-3" />
      启动了{TIER_COPY[part.tier] ?? '执行环境'} {part.tier}
      {part.createMs > 0 && <span>· {part.createMs < 1000 ? `${Math.round(part.createMs)} ms` : `${(part.createMs / 1000).toFixed(1)} s`}</span>}
    </div>
  )
}

export function SummaryPart(props: DataMessagePartProps) {
  const part = partData<'summary'>(props)
  return (
    <div className="my-3 rounded-lg border border-ok/40 bg-ok/5 px-3.5 py-3">
      <div className="mb-1 flex items-center gap-2 text-sm font-medium text-ok">
        <CircleCheck className="size-4" /> 完成
      </div>
      <Markdown mode="static" className="md text-sm">
        {part.text}
      </Markdown>
    </div>
  )
}

export function NoticePart(props: DataMessagePartProps) {
  const part = partData<'notice'>(props)
  return (
    <div className={cn('my-3 flex items-center gap-3 text-xs', part.tone === 'warn' ? 'text-warn' : 'text-muted-foreground')}>
      <span className="h-px flex-1 bg-border" />
      {part.text}
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

export function SourcesPart(props: DataMessagePartProps) {
  const { sources } = props.data as { sources?: AnswerSource[] }
  if (!sources?.length) return null
  return (
    <div className="mt-3 border-t pt-2">
      <p className="mb-1 text-[11px] tracking-wide text-muted-foreground">来源</p>
      <ol className="space-y-0.5">
        {sources.map((source, index) => (
          <li key={source.url} className="flex items-baseline gap-1.5 text-[12px] leading-relaxed">
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">[{index + 1}]</span>
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 truncate text-muted-foreground hover:text-foreground hover:underline"
            >
              {source.title}
            </a>
          </li>
        ))}
      </ol>
    </div>
  )
}

export const DATA_PARTS = {
  plan: PlanPart,
  step: StepPart,
  ask: AskPart,
  deliverable: DeliverablePart,
  preview: PreviewPart,
  error: ErrorPart,
  sandbox: SandboxPart,
  summary: SummaryPart,
  sources: SourcesPart,
  notice: NoticePart,
  process: ProcessPart,
  reasoning: ReasoningPart,
}
