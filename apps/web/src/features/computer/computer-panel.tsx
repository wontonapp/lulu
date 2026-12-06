import { AppWindow, Folders, Globe, PanelRightClose, SquareTerminal } from '@/components/icons'

import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Surface } from '@/features/chat/task-context'
import { useIsMobile } from '@/hooks/use-media'
import type { PreviewPick } from '@/lib/pick'
import type { Marker, TaskView, ToolView, WireEvent } from '@/lib/task-view'
import { cn } from '@/lib/utils'

import { BrowserView } from './browser-view'
import { FilesView } from './files-view'
import { PreviewView } from './preview-view'
import { TerminalView } from './terminal-view'
import { DirectCard } from './direct-card'
import { Timeline } from './timeline'

const TIER_TITLE: Record<string, string> = {
  L0: 'L0 轻量环境（进程内）',
  L1: 'L1 容器（gVisor）',
  L2: 'L2 虚拟机（Kata）',
}

/** The command on screen while the task (as of the shown step) is running and the call has not returned. */
function runningCommand(view: TaskView): ToolView | null {
  if (view.status !== 'running') return null
  const last = view.terminal.findLast((line) => line.stream === 'cmd')
  const tool = last ? view.tools[last.callId] : undefined
  return tool && !tool.done ? tool : null
}

function TierBadges({ view }: { view: TaskView }) {
  const tiers = Object.values(view.sandboxes)
  const onHost = Object.values(view.tools).some((tool) => tool.executor === 'local')
  if (tiers.length === 0 && !onHost) return null
  return (
    <span className="flex items-center gap-1">
      {onHost && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center gap-1 rounded border border-warn/50 px-1.5 py-px text-[10px] text-warn">
              <span className="size-1.5 rounded-full bg-warn" />
              服务器本机
            </span>
          </TooltipTrigger>
          <TooltipContent>执行环境连不上时，有些命令直接在服务器上运行，没有沙箱隔离</TooltipContent>
        </Tooltip>
      )}
      {tiers.map((s) => (
        <Tooltip key={s.tier}>
          <TooltipTrigger asChild>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded border px-1.5 py-px font-mono text-[10px]',
                s.state === 'ready' ? 'border-ok/40 text-ok' : s.state === 'claiming' ? 'border-info/40 text-info' : 'text-muted-foreground',
              )}
            >
              <span className={cn('size-1.5 rounded-full', s.state === 'ready' ? 'bg-ok' : s.state === 'claiming' ? 'animate-breathe bg-info' : 'bg-muted-foreground/40')} />
              {s.tier}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {TIER_TITLE[s.tier] ?? s.tier} · {s.state === 'ready' ? '运行中' : s.state === 'claiming' ? '启动中' : '已回收'}
          </TooltipContent>
        </Tooltip>
      ))}
    </span>
  )
}

export function ComputerPanel({
  taskId,
  view,
  events,
  markers,
  cursor,
  onCursor,
  surface,
  onSurface,
  focusPath,
  liveTask,
  onPick,
  onCollapse,
}: {
  taskId: string | null
  view: TaskView
  events: readonly WireEvent[]
  /** Stops from the whole event stream, independent of the replay cursor. */
  markers: Marker[]
  cursor: number | null
  onCursor: (seq: number | null) => void
  surface: Surface
  onSurface: (surface: Surface) => void
  focusPath: string | null
  /** The task itself (not the replayed point) is still working. */
  liveTask: boolean
  onPick?: (pick: PreviewPick) => void
  onCollapse?: () => void
}) {
  const replaying = cursor !== null
  const working = view.status === 'running' || view.status === 'waiting_user'
  const mobile = useIsMobile()
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      {!mobile && (
        <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <span className="text-sm font-medium">噜噜的电脑</span>
          <TierBadges view={view} />
          <span className="flex-1" />
          {onCollapse && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" onClick={onCollapse} aria-label="收起电脑面板">
                  <PanelRightClose />
                </Button>
              </TooltipTrigger>
              <TooltipContent>收起</TooltipContent>
            </Tooltip>
          )}
        </div>
      )}
      {events.length > 0 && (
        <div className={cn('shrink-0 border-b', replaying && 'bg-warn/8')}>
          <Timeline events={events} markers={markers} cursor={cursor} onCursor={onCursor} live={liveTask} />
        </div>
      )}
      <DirectCard />
      <Tabs value={surface} onValueChange={(v) => onSurface(v as Surface)} className="flex min-h-0 flex-1 flex-col gap-0">
        <div className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5">
          <TabsList className={mobile ? 'h-8 flex-1' : 'h-8 w-full'}>
            <TabsTrigger value="terminal" className="text-xs">
              <SquareTerminal /> 终端
            </TabsTrigger>
            <TabsTrigger value="browser" className="text-xs">
              <AppWindow /> 浏览器
            </TabsTrigger>
            <TabsTrigger value="files" className="text-xs">
              <Folders /> 文件
            </TabsTrigger>
            <TabsTrigger value="preview" className="text-xs">
              <Globe /> 预览
            </TabsTrigger>
          </TabsList>
          {mobile && <TierBadges view={view} />}
        </div>
        <TabsContent value="terminal" forceMount className="min-h-0 flex-1 overflow-hidden data-[state=inactive]:hidden">
          <TerminalView lines={view.terminal} running={runningCommand(view)} live={liveTask && !replaying} />
        </TabsContent>
        <TabsContent value="browser" className="min-h-0 flex-1 overflow-hidden">
          <BrowserView taskId={taskId} view={view} live={!replaying && working} />
        </TabsContent>
        <TabsContent value="files" className="min-h-0 flex-1 overflow-hidden">
          <FilesView taskId={taskId} view={view} replaying={replaying} focusPath={focusPath} />
        </TabsContent>
        <TabsContent value="preview" className="min-h-0 flex-1 overflow-hidden">
          <PreviewView taskId={taskId} view={view} onPick={onPick} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
