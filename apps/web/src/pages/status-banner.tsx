import { CircleDashed, Clock, History, Play, RotateCw, RotateCcw } from '@/components/icons'

import { Button } from '@/components/ui/button'
import type { StreamState } from '@/hooks/use-task-stream'
import { cn } from '@/lib/utils'

function Strip({ tone, children }: { tone: 'info' | 'warn' | 'muted'; children: React.ReactNode }) {
  return (
    <div
      data-kubai-trigger
      className={cn(
        'mb-2 flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px]',
        tone === 'info' && 'border-info/30 bg-info/8',
        tone === 'warn' && 'border-warn/40 bg-warn/10',
        tone === 'muted' && 'bg-muted/60',
      )}
    >
      {children}
    </div>
  )
}

export function StatusBanner({
  status,
  queuePosition,
  seen,
  replaying,
  liveTask,
  streamState,
  unfinishedSteps,
  onRestart,
  onLive,
  onResume,
  onCarryOn,
}: {
  status: string | null
  queuePosition: number | null
  seen: boolean
  replaying: boolean
  liveTask: boolean
  streamState: StreamState
  unfinishedSteps: number
  onLive: () => void
  onRestart: () => void
  onResume: () => void
  onCarryOn: () => void
}) {
  if (replaying) {
    return (
      <Strip tone="warn">
        <History className="size-4 text-warn" />
        <span className="flex-1">正在回放这一步当时的样子</span>
        <Button size="sm" variant="outline" className="h-7" onClick={onLive}>
          {liveTask ? '回到实时' : '回到最后'}
        </Button>
      </Strip>
    )
  }
  if (seen) {
    return (
      <Strip tone="info">
        <CircleDashed className="size-4 text-info" />
        <span className="flex-1">看到了</span>
      </Strip>
    )
  }
  if (streamState === 'updating') {
    return (
      <Strip tone="info">
        <RotateCw className="size-4 text-info" />
        <span className="flex-1">服务器正在更新，稍等几秒，这一步做完会自动接上，不用刷新。</span>
      </Strip>
    )
  }
  if (streamState === 'reconnecting') {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    return (
      <Strip tone="info">
        <RotateCw className="size-4 text-info" />
        <span className="flex-1">
          {offline ? '连接断了，正在重连。任务在服务器上继续跑。' : '服务器正在更新，稍等几秒，好了会自动接上，不用刷新。'}
        </span>
      </Strip>
    )
  }
  if (status === 'queued') {
    return (
      <Strip tone="info">
        <Clock className="size-4 text-info" />
        <span className="flex-1">{queuePosition ? `排队中，第 ${queuePosition} 位` : '排队中'}。前面的任务结束后自动开始。</span>
      </Strip>
    )
  }
  if (status === 'failed' || status === 'interrupted' || status === 'cancelled') {
    return (
      <Strip tone="warn">
        {unfinishedSteps > 0 ? <CircleDashed className="size-4 text-warn" /> : <Play className="size-4 text-warn" />}
        <span className="flex-1">
          {status === 'cancelled'
            ? '任务停在这里了，已经上传的文件和做过的事都还在'
            : unfinishedSteps > 0
              ? `任务停在这里了，计划还有 ${unfinishedSteps} 步没做完；上传的文件都还在`
              : '任务停在这里了，已经上传的文件和做过的事都还在'}
        </span>
        <Button size="sm" className="h-7" onClick={unfinishedSteps > 0 ? onCarryOn : onResume}>
          接着做
        </Button>
        <Button size="sm" variant="outline" className="h-7 gap-1" onClick={onRestart}>
          <RotateCcw className="size-3.5" /> 重来一次
        </Button>
      </Strip>
    )
  }
  return null
}
