import { CircleAlert, Pause, RotateCw, Square } from '@/components/icons'
import { useEffect, useMemo, useRef } from 'react'
import type { ActivityBatch } from '@cellar/shared'
import { Link } from 'react-router'

import { cn } from '@/lib/utils'

import { ContextMeter } from './context-meter'
import { canContinue, failText, type Round } from './model'
import type { StepGroup } from './status-steps'
import { StepLines } from './step-lines'

/**
 * What led up to now: earlier steps, a failed round, a quota pause, background
 * tasks. What it is doing this moment is the capsule under the face, and the
 * way to stop it is the send button, so neither is repeated here.
 */
export function StatusPanel({
  earlier,
  tasks,
  batch,
  context,
  pausedAt,
  failedRound,
  onStopTask,
  onStopAll,
  onRetry,
  onClose,
}: {
  /** Folded steps before the current one, oldest first. */
  earlier: StepGroup[]
  tasks: { id: string; title: string; status: string; progress: number }[]
  batch: Pick<ActivityBatch, 'total' | 'done'> | null
  context: { used: number; window: number } | null
  pausedAt: string | null
  failedRound: Round | null
  onStopTask: (taskId: string) => void
  onStopAll: () => void
  onRetry: (round: Round) => void
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  // Newest first: the top line is what happened just before now.
  const groups = useMemo(() => [...earlier].reverse(), [earlier])

  useEffect(() => {
    const away = (event: PointerEvent): void => {
      const at = event.target
      if (!(at instanceof Node) || box.current?.contains(at)) return
      // The status line toggles the panel itself.
      if (at instanceof Element && at.closest('[data-status-bar]')) return
      onClose()
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])

  return (
    <div ref={box} data-status-panel className="glass-panel status-panel flex flex-col overflow-hidden rounded-3xl text-left">
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-2">
        <ContextMeter context={context} />
        {failedRound && (
          <div className={cn('mx-1 mb-1 space-y-1 rounded-2xl p-2.5', failedRound.category === 'step_limit' ? 'bg-muted/60' : 'bg-destructive/[0.07]')}>
            <p className={cn('flex items-center gap-1.5 text-xs', failedRound.category === 'step_limit' ? 'text-muted-foreground' : 'text-destructive')}>
              {failedRound.category === 'step_limit' ? <Pause className="size-3.5 shrink-0" /> : <CircleAlert className="size-3.5 shrink-0" />}
              <span className="flex-1">{failText(failedRound.category)}</span>
              {canContinue(failedRound.category) && <button type="button" className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-card px-2.5 text-foreground shadow-sm hover:bg-accent" data-track="round.retry" onClick={() => onRetry(failedRound)}>
                <RotateCw className="size-3" /> 继续原任务
              </button>}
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

        {groups.length > 0 && <StepLines groups={groups} className="pl-3" />}

        {pausedAt && (
          <div className="mx-1 flex items-center gap-2 rounded-2xl bg-destructive/[0.07] p-2.5 text-xs not-first:mt-2">
            <p className="flex-1 font-medium text-destructive">到了用量上限，{new Date(pausedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 恢复</p>
            <Link to="/settings/quota" className="inline-flex h-8 shrink-0 items-center rounded-full bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90">
              去加点
            </Link>
          </div>
        )}

        {tasks.length > 0 && (
          <div className="px-1 pt-1 not-first:mt-2 not-first:border-t not-first:border-foreground/[0.06] not-first:pt-2">
            <div className="flex items-center gap-2 pb-1 pl-2">
              <p className="flex-1 text-xs font-medium">
                任务
                {batch && <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">做完 {batch.done}/{batch.total}</span>}
              </p>
              <button type="button" className="h-7 rounded-full bg-foreground/[0.07] px-2.5 text-[11px] hover:bg-foreground/[0.12]" onClick={onStopAll}>
                全部停下
              </button>
            </div>
            {tasks.map((task) => (
              <div key={task.id} className="flex min-h-10 items-center gap-1 rounded-xl hover:bg-foreground/[0.05]">
                <Link to={`/t/${task.id}`} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 pl-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{task.title}</span>
                    {task.status === 'queued' && task.progress > 0 ? (
                      <span className="block text-[11px] text-muted-foreground">排队第 {task.progress} 位</span>
                    ) : (
                      task.progress > 0 && (
                        <span className="mt-1 block h-1 overflow-hidden rounded-full bg-foreground/[0.08]">
                          <span className="block h-full rounded-full bg-seal" style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }} />
                        </span>
                      )
                    )}
                  </span>
                  {task.status === 'waiting_user' && <span className="shrink-0 text-[11px] text-warn">等你</span>}
                </Link>
                <button type="button" className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/[0.08]" aria-label={`停止 ${task.title}`} data-track="task.stop" onClick={() => onStopTask(task.id)}>
                  <Square className="size-3 fill-current" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
