import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { ChevronRight, ExternalLink } from '@/components/icons'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { describeCategory } from '@/lib/errors'
import { describeTool, stringifyResult, toolLabel } from '@/lib/tools'
import { cn } from '@/lib/utils'

import { useTaskContext } from './task-context'

function seconds(from: string, to: string | undefined): string {
  if (!to) return ''
  const ms = Date.parse(to) - Date.parse(from)
  if (!Number.isFinite(ms) || ms < 0) return ''
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

function Block({ title, children, tone }: { title: string; children: string; tone?: 'error' }) {
  if (!children.trim()) return null
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{title}</div>
      <pre
        className={cn(
          'scrollbar-thin max-h-64 overflow-auto rounded-md bg-muted/70 p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all',
          tone === 'error' && 'bg-destructive/8 text-destructive',
        )}
      >
        {children}
      </pre>
    </div>
  )
}

function argsText(name: string, args: Record<string, unknown>): string {
  if (name === 'shell.run' && typeof args.command === 'string') return args.command
  if (name === 'python.run' && typeof args.code === 'string') return args.code
  if (name === 'file.write' && typeof args.content === 'string') return `${String(args.path)}\n\n${args.content}`
  return stringifyResult(args)
}

/** One tool call with its own expander; used both standalone and inside a group. */
export function ToolRow({
  callId,
  fallbackName,
  fallbackArgs,
  fallbackResult,
  fallbackError,
}: {
  callId: string
  fallbackName?: string
  fallbackArgs?: Record<string, unknown>
  fallbackResult?: unknown
  fallbackError?: boolean
}) {
  const { view, openSurface, replaying } = useTaskContext()
  const [open, setOpen] = useState(false)
  const tool = view.tools[callId]
  const args = (tool?.args ?? fallbackArgs ?? {}) as Record<string, unknown>
  const name = tool?.name ?? fallbackName ?? 'tool'
  const done = tool?.done ?? fallbackResult !== undefined
  const failed = tool ? tool.ok === false : fallbackError === true
  const lost = !done && !replaying && ['done', 'failed', 'cancelled', 'interrupted'].includes(view.status ?? '')
  const stalled = lost && ['done', 'failed', 'interrupted', 'cancelled'].includes(view.status ?? '')
  const { icon: Icon, verb, target } = toolLabel({ name, args, done: done || lost })
  const surface = describeTool(name, args).surface
  const took = tool ? seconds(tool.ts, tool.doneTs) : ''
  const failure = failed ? describeCategory(tool?.category, tool?.error) : null

  return (
    <div className="my-0.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          'group flex w-full max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground',
          open && 'bg-muted/70 text-foreground',
        )}
      >
        <span className={cn('grid size-5 shrink-0 place-items-center rounded border bg-card', failed && 'border-destructive/40 text-destructive')}>
          {done || lost ? <Icon className="size-3" /> : <Spinner className="size-3 text-seal" />}
        </span>
        <span className="shrink-0">{verb}</span>
        {target && <span className="min-w-0 truncate rounded bg-muted px-1.5 font-mono text-xs text-foreground/80">{target}</span>}
        {failed && <span className="shrink-0 text-xs text-destructive">失败</span>}
        {tool?.executor === 'local' && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="shrink-0 rounded border border-warn/40 px-1 text-[10px] text-warn">本机</span>
            </TooltipTrigger>
            <TooltipContent>执行环境当时连不上，这一步直接在服务器上运行，没有沙箱隔离</TooltipContent>
          </Tooltip>
        )}
        {stalled ? (
          <span className="shrink-0 text-xs text-warn">超时</span>
        ) : lost ? (
          <span className="shrink-0 text-xs text-muted-foreground/80">结果没有记录</span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 font-mono text-[11px] opacity-70">
          {took}
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        </span>
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-7 space-y-2.5 border-l pl-3">
          <Block title={name === 'shell.run' ? '命令' : name === 'python.run' ? '代码' : '参数'}>{argsText(name, args)}</Block>
          {tool?.output && <Block title="输出">{tool.output.slice(-6000)}</Block>}
          {failure ? (
            <div className="space-y-1">
              <p className="text-sm text-destructive">
                {failure.title} · {failure.hint}
              </p>
              {tool?.error && <Block title="错误" tone="error">{tool.error}</Block>}
            </div>
          ) : (
            done && <Block title="结果">{stringifyResult(tool?.result ?? fallbackResult).slice(0, 8000)}</Block>
          )}
          {!done && !lost && !tool?.output && <p className="text-xs text-muted-foreground">还在运行…</p>}
          {stalled && <p className="text-xs text-warn">这次调用卡住了，任务已经停下；点继续会换个做法接着做。</p>}
          {lost && !stalled && <p className="text-xs text-muted-foreground">任务已经结束，但这次调用的结果没有记录下来。</p>}
          {surface && (
            <Button variant="ghost" size="sm" className="-ml-2 h-7 text-xs" onClick={() => openSurface(surface)}>
              <ExternalLink /> 在电脑里看
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** Standalone message part: one ToolRow keyed by assistant-ui's call id. */
export function ToolLine(props: ToolCallMessagePartProps) {
  return (
    <ToolRow
      callId={props.toolCallId}
      fallbackName={props.toolName}
      fallbackArgs={props.args as Record<string, unknown> | undefined}
      fallbackResult={props.result}
      fallbackError={props.isError}
    />
  )
}
