import { humanizePreviewLinks } from '@cellar/shared'
import type { DataMessagePartProps } from '@assistant-ui/react'
import { ChevronRight, CircleCheck, TriangleAlert } from '@/components/icons'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Spinner } from '@/components/ui/spinner'
import { Markdown } from '@/features/markdown'

import { processLabel } from '@/lib/tools'
import type { TurnPart } from '@/lib/task-view'
import { cn } from '@/lib/utils'

import { PlanCard, planProgress } from './plan-card'
import { useTaskContext } from './task-context'
import { ToolRow } from './tool-line'
import { useBoxScrollFollow, useThreadScrollAnchor } from './use-scroll-follow'

export interface ProcessFoldState {
  open: boolean
  live: boolean
}

export const ProcessFoldStoreContext = createContext<Map<string, ProcessFoldState> | null>(null)

export interface ProcessData {
  turnId?: string
  parts: TurnPart[]
  steps: number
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
      <span className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">{part.title}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

/** One thinking segment: a plain process row. It stays one line while it runs too; the text is there when asked for. */
export function ReasoningRow({ part }: { part: Extract<TurnPart, { kind: 'reasoning' }> }) {
  const preserveAnchor = useThreadScrollAnchor()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const wasDone = useRef(part.done)
  const boxFollow = useBoxScrollFollow(body, open && !part.done, part.text)

  useEffect(() => {
    if (part.done && !wasDone.current) setOpen(false)
    wasDone.current = part.done
  }, [part.done])

  const toggle = (): void => {
    const nextOpen = !open
    if (nextOpen) boxFollow.reset()
    preserveAnchor(buttonRef.current, () => {
      setOpen(nextOpen)
    })
  }

  return (
    <div className="my-0.5">
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className={cn(
          'flex w-full max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground',
          open && 'bg-muted/70 text-foreground',
        )}
      >
        {part.done ? <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} /> : <Spinner className="size-3.5 shrink-0" />}
        <span className="min-w-0 truncate">{part.done ? '思考' : '思考中…'}</span>
      </button>
      {open && (
        <div
          ref={body}
          data-reasoning-scroll
          onScroll={boxFollow.onScroll}
          className="scrollbar-thin mt-1 mb-2 ml-4 max-h-[22rem] overflow-y-auto border-l pl-2 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"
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

function ProcessRow({ part, streaming }: { part: TurnPart; streaming: boolean }) {
  switch (part.kind) {
    case 'text':
      return (
        <div className="md my-2 text-[13px] text-muted-foreground">
          <Markdown mode={streaming ? 'streaming' : 'static'} isAnimating={streaming}>
            {humanizePreviewLinks(part.text)}
          </Markdown>
        </div>
      )
    case 'tool':
      return <ToolRow callId={part.callId} />
    case 'reasoning':
      return <ReasoningRow part={part} />
    case 'step':
      return <StepLine part={part} />
    case 'plan':
      return null
    case 'sandbox':
      return <div className="my-1 px-2 text-xs text-muted-foreground">准备了运行环境</div>
    case 'notice':
      return (
        <div className={cn('my-1 flex items-center gap-1.5 px-2 text-xs', part.tone === 'warn' ? 'text-warn' : 'text-muted-foreground')}>
          {part.tone === 'muted' && <CircleCheck className="size-3.5 shrink-0 text-ok" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{part.text}</span>
        </div>
      )
    default:
      return null
  }
}

function ProcessBlock({ processKey, data }: { processKey: string; data: ProcessData }) {
  const { view } = useTaskContext()
  const foldStore = useContext(ProcessFoldStoreContext)
  const preserveAnchor = useThreadScrollAnchor()
  const headerRef = useRef<HTMLButtonElement>(null)
  const live = data.live === true
  const saved = foldStore?.get(processKey)
  const restored = saved !== undefined && saved.live === live
  // Closed while it runs as well: the header is the status line, the steps are one click away.
  const [open, setOpen] = useState(restored ? saved.open : false)
  const wasLive = useRef(live)

  useEffect(() => {
    if (!live && wasLive.current) {
      setOpen(false)
      foldStore?.delete(processKey)
    }
    wasLive.current = live
  }, [live, foldStore, processKey])

  const toggle = (): void => {
    const nextOpen = !open
    foldStore?.set(processKey, { open: nextOpen, live })
    preserveAnchor(headerRef.current, () => {
      setOpen(nextOpen)
    })
  }

  const hasPlan = data.parts.some((part) => part.kind === 'plan') && view.plan.length > 0
  const progress = hasPlan ? planProgress(view.plan) : null
  const showProgress = progress !== null && progress.total > 0 && (live || progress.done < progress.total)

  return (
    <div className="my-0.5" data-process-block>
      <button
        ref={headerRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className={cn(
          'group flex w-full max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground',
          data.warn && 'text-destructive',
          open && 'bg-muted/70 text-foreground',
        )}
      >
        {live && <Spinner className="size-3.5 shrink-0" />}
        {data.warn && <TriangleAlert className="size-3.5 shrink-0 text-destructive" />}
        <span className="min-w-0 truncate">
          {/* A turn with a plan counts in plan steps from start to finish; tool calls are a different count and would read as contradicting it. */}
          {processLabel(hasPlan ? 0 : data.steps)}
          {data.warn && data.failed > 0 ? `，${data.failed} 步出错` : ''}
        </span>
        {showProgress && (
          <span className="shrink-0 font-mono text-xs text-muted-foreground" data-process-plan-progress>
            · {progress.done}/{progress.total}
          </span>
        )}
        <ChevronRight className={cn('ml-auto size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-4 border-l pl-2">
          {hasPlan && <PlanCard steps={view.plan} defaultOpen={live} className="mt-1 mb-2" />}
          {data.parts.map((part, index) => (
            <ProcessRow key={index} part={part} streaming={live && index === data.parts.length - 1} />
          ))}
        </div>
      )}
    </div>
  )
}

/** One main process block per turn, folded to its header until opened. */
export function ProcessPart(props: DataMessagePartProps) {
  const data = props.data as ProcessData
  const { taskId } = useTaskContext()
  const processKey = `${taskId ?? ''}:${data.turnId ?? ''}`
  return <ProcessBlock key={processKey} processKey={processKey} data={data} />
}
