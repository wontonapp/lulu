import { CircleAlert, RotateCw, Square, X } from '@/components/icons'
import { Link } from 'react-router'

import { formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { failText, liveStatus, type ActivityTarget, type AgentState, type Round, type ToolCategory } from './model'

export interface ActivityStep {
  key: string
  text: string
}

/** What the agent is doing right now, in plain words; no reasoning or arguments. */
export function StatusPanel({
  mobile,
  state,
  tool,
  target,
  running,
  steps,
  tasks,
  batch,
  quota,
  lastFinishedAt,
  failedRound,
  onStop,
  onStopTask,
  onStopAll,
  onRetry,
  onClose,
}: {
  mobile: boolean
  state: AgentState
  tool: ToolCategory | null
  target: ActivityTarget | null
  running: boolean
  steps: ActivityStep[]
  tasks: { id: string; title: string; status: string; progress: number }[]
  batch: { total: number; done: number } | null
  quota: { rule: string; period: 'hour' | 'day' | 'week'; limit: number; used: number; resetsAt: string; paused: boolean } | null
  lastFinishedAt: string | null
  failedRound: Round | null
  onStop: () => void
  onStopTask: (taskId: string) => void
  onStopAll: () => void
  onRetry: (round: Round) => void
  onClose: () => void
}) {
  const current = running ? steps[steps.length - 1]?.text ?? liveStatus(state, tool, target) : liveStatus(state, tool, target)
  return (
    <div
      className={cn(
        'z-30 flex flex-col border bg-popover shadow-lg',
        mobile ? 'fixed inset-x-0 bottom-0 max-h-[72vh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)]' : 'mt-1 w-80 max-w-full rounded-xl',
      )}
    >
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{current}</span>
        <button type="button" className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted" onClick={onClose} aria-label="关闭状态">
          <X className="size-4" />
        </button>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {failedRound && (
          <div className="mb-2 space-y-1 rounded-md border border-destructive/30 bg-destructive/5 p-2">
            <p className="flex items-center gap-1.5 text-xs text-destructive">
              <CircleAlert className="size-3.5 shrink-0" />
              <span className="flex-1">{failText(failedRound.category)}</span>
              <button type="button" className="flex h-6 items-center gap-1 rounded-full border border-destructive/25 bg-card px-2 text-foreground hover:bg-accent" onClick={() => onRetry(failedRound)}>
                <RotateCw className="size-3" /> 重试
              </button>
            </p>
            {failedRound.process && failedRound.process.steps.length > 0 && (
              <details className="text-[11px] text-muted-foreground">
                <summary className="cursor-pointer">详情</summary>
                <ul className="mt-1 space-y-0.5">
                  {failedRound.process.steps.map((step) => (
                    <li key={step.key}>{step.text}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        {steps.length > 0 ? (
          <ol className="space-y-1">
            {steps.map((step) => (
              <li key={step.key} className="text-xs leading-relaxed text-muted-foreground">
                {step.text}
              </li>
            ))}
          </ol>
        ) : (
          // The header already says the state; only add what it does not.
          !failedRound && lastFinishedAt && (state === 'idle' || state === 'unavailable' || state === 'unknown') && (
            <p className="py-1 text-xs text-muted-foreground">上次做完 {formatRelative(lastFinishedAt)}</p>
          )
        )}

        {quota && (
          <div className={cn('mt-3 space-y-1.5 rounded-md border p-2.5 text-xs', quota.paused ? 'border-destructive/25 bg-destructive/5' : 'bg-card')}>
            <p className={quota.paused ? 'font-medium text-destructive' : 'font-medium'}>{quota.paused ? '到了用量上限：' : '用量：'}{quota.rule}</p>
            <span className="block h-1 overflow-hidden rounded-full bg-accent">
              <span className={cn('block h-full rounded-full', quota.paused ? 'bg-destructive' : 'bg-primary')} style={{ width: `${Math.min(100, Math.round((quota.used / Math.max(1, quota.limit)) * 100))}%` }} />
            </span>
            <p className="text-muted-foreground">
              {quota.used} / {quota.limit} 点，{new Date(quota.resetsAt).toLocaleString('zh-CN', { hour12: false })} 恢复
            </p>
            <Link
              to="/settings"
              className={cn('inline-flex h-8 items-center rounded-full px-3', quota.paused ? 'bg-primary font-medium text-primary-foreground hover:bg-primary/90' : 'border border-input bg-card hover:bg-accent')}
            >
              去设置里加点
            </Link>
          </div>
        )}
        {tasks.length > 0 && (
          <div className="mt-3 space-y-1">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-[11px] font-medium text-muted-foreground">
                后台任务{batch ? `（已完成 ${batch.done}/${batch.total}）` : ''}
              </p>
              <button type="button" className="rounded-full border border-input bg-card px-2 py-0.5 text-[11px] hover:bg-accent" onClick={onStopAll}>
                全部停下
              </button>
            </div>
            {tasks.map((task) => (
              <div key={task.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs">{task.title}</span>
                  {task.status === 'queued' && task.progress > 0 ? (
                    <span className="block text-[11px] text-muted-foreground">排队第 {task.progress} 位</span>
                  ) : (
                    task.progress > 0 && (
                      <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                        <span className="block h-full rounded-full bg-seal" style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }} />
                      </span>
                    )
                  )}
                </span>
                <button type="button" className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label={`停止 ${task.title}`} data-track="task.stop" onClick={() => onStopTask(task.id)}>
                  <Square className="size-3 fill-current" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {running && (
        <div className="shrink-0 border-t p-2">
          <button type="button" className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-input bg-card text-xs hover:bg-accent" onClick={onStop}>
            <Square className="size-3 fill-current" /> 停止这一轮
          </button>
        </div>
      )}
      {mobile && <div className="h-2 shrink-0" />}
    </div>
  )
}
