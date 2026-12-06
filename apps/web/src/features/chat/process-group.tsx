import type { DataMessagePartProps } from '@assistant-ui/react'
import { ChevronRight, CircleCheck, TriangleAlert } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '@/components/ui/spinner'
import { Markdown } from '@/features/markdown'

import { processLabel } from '@/lib/tools'
import type { TurnPart } from '@/lib/task-view'
import { cn } from '@/lib/utils'

import { PlanCard } from './plan-card'
import { useTaskContext } from './task-context'
import { ToolRow } from './tool-line'

export interface ProcessData {
  parts: TurnPart[]
  steps: number
  durationMs: number
  failed: number
  warn: boolean
  live?: boolean
}

function StepLine({ part }: { part: Extract<TurnPart, { kind: 'step' }> }) {
  const { view } = useTaskContext()
  const index = view.plan.findIndex((step) => step.id === part.stepId)
  return (
    <div className="mt-3 mb-1 flex items-center gap-2 text-xs">
      <span className="font-mono text-muted-foreground">{index >= 0 ? String(index + 1).padStart(2, '0') : '··'}</span>
      <span className="font-medium text-foreground">{part.title}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

/** One thinking segment: a plain process row, open and scrolling while it runs. */
export function ReasoningRow({ part }: { part: Extract<TurnPart, { kind: 'reasoning' }> }) {
  const [open, setOpen] = useState(!part.done)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setOpen(!part.done)
  }, [part.done])
  useEffect(() => {
    if (open && !part.done) body.current?.scrollTo({ top: body.current.scrollHeight })
  }, [part.text, open, part.done])
  const took = Math.max(1, Math.round((part.durationMs ?? 0) / 1000))
  return (
    <div className="my-0.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={cn(
          'flex w-full max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground',
          open && 'bg-muted/70 text-foreground',
        )}
      >
        {part.done ? <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} /> : <Spinner className="size-3.5 shrink-0" />}
        <span className="min-w-0 truncate">{part.done ? `思考 ${took} 秒` : '思考中…'}</span>
      </button>
      {open && (
        <div
          ref={body}
          className="scrollbar-thin mt-1 mb-2 ml-4 max-h-[22rem] overflow-y-auto border-l pl-2 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground"
        >
          {part.text}
          {!part.done && <span className="ml-0.5 inline-block animate-pulse text-seal">▍</span>}
        </div>
      )}
    </div>
  )
}

export function ReasoningPart(props: DataMessagePartProps) {
  const part = props.data as Extract<TurnPart, { kind: 'reasoning' }>
  return <ReasoningRow part={part} />
}

function ProcessRow({ part }: { part: TurnPart }) {
  const { view } = useTaskContext()
  switch (part.kind) {
    case 'text':
      return (
        <div className="md my-2 text-[13px] text-muted-foreground">
          <Markdown mode="static">{part.text}</Markdown>
        </div>
      )
    case 'tool':
      return <ToolRow callId={part.callId} />
    case 'reasoning':
      return <ReasoningRow part={part} />
    case 'step':
      return <StepLine part={part} />
    case 'plan':
      return <PlanCard steps={view.plan} defaultOpen={false} />
    case 'sandbox':
      return <div className="my-1 px-2 text-xs text-muted-foreground">准备了运行环境</div>
    case 'notice':
      return (
        <div className={cn('my-1 flex items-center gap-1.5 px-2 text-xs', part.tone === 'warn' ? 'text-warn' : 'text-muted-foreground')}>
          {part.tone === 'muted' && <CircleCheck className="size-3.5 text-ok" />}
          {part.text}
        </div>
      )
    default:
      return null
  }
}

/** Everything a finished turn did, folded above its answer. */
export function ProcessPart(props: DataMessagePartProps) {
  const data = props.data as ProcessData
  const [open, setOpen] = useState(data.live === true)
  const wasLive = useRef(data.live === true)
  useEffect(() => {
    if (data.live && !wasLive.current) setOpen(true)
    if (!data.live && wasLive.current) setOpen(false)
    wasLive.current = data.live === true
  }, [data.live])
  return (
    <div className="my-0.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={cn(
          'group flex w-full max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground',
          data.warn && 'text-destructive',
          open && 'bg-muted/70 text-foreground',
        )}
      >
        {data.live && <Spinner className="size-3.5 shrink-0" />}
        {data.warn && <TriangleAlert className="size-3.5 shrink-0 text-destructive" />}
        <span className="min-w-0 truncate">
          {processLabel(data.steps, data.durationMs)}
          {data.warn && data.failed > 0 ? `，${data.failed} 步出错` : ''}
        </span>
        <ChevronRight className={cn('ml-auto size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-4 border-l pl-2">
          {data.parts.map((part, index) => (
            <ProcessRow key={index} part={part} />
          ))}
        </div>
      )}
    </div>
  )
}
