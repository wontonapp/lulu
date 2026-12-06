import { CircleCheck, PlugBolt, RotateCw } from '@/components/icons'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDuration, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { useQueueLive, useQueueProbe } from './data'
import type { QueueJob } from './types'
import { Dot, Mono, Tag } from './ui'

const STATE: Record<string, { text: string; tone: string }> = {
  queued: { text: '排队中', tone: 'warn' },
  dispatched: { text: '已派发', tone: 'seal' },
  running: { text: '生成中', tone: 'seal' },
  failed: { text: '失败', tone: 'danger' },
  cancelled: { text: '已取消', tone: 'muted' },
}

function etaText(seconds: number | null): string {
  if (seconds === null) return '预计时间计算中'
  if (seconds < 10) return '不到 10 秒'
  if (seconds < 60) return `约 ${seconds} 秒`
  if (seconds < 3600) return `约 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  return `约 ${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
}

/** Under a second still reads as a count, not as the formatter's「不到 1 秒」. */
function usedText(startedAt: string | null | undefined): string {
  const ms = startedAt ? Date.now() - Date.parse(startedAt) : 0
  return ms < 1000 ? '0 秒' : formatDuration(ms)
}

function JobCard({ job }: { job: QueueJob }) {
  const state = STATE[job.state] ?? { text: job.state, tone: 'muted' }
  return (
    <article className={cn('rounded-lg border bg-card p-3 text-sm', job.mine && 'border-l-2 border-l-foreground/40 bg-muted/30')}>
      <div className="flex flex-wrap items-center gap-2">
        <Mono className="text-xs text-muted-foreground">#{job.position}</Mono>
        <Tag>{job.kind === 'image' ? '生图' : job.orderKind === 'character' ? '角色' : '变身'}</Tag>
        <Tag tone={state.tone}>{state.text}</Tag>
        <span className="min-w-0 flex-1 truncate">
          {job.mine ? `我 · ${job.action ?? ''}` : `${job.user}${job.action ? ` · ${job.action}` : ''}`}
        </span>
        {job.orderId && (
          <Button size="sm" variant="outline" className="h-7" asChild>
            <Link to={`/pets/mint/${job.orderId}`}>查看单子</Link>
          </Button>
        )}
      </div>
      {job.orderSummary && <p className="mt-1 truncate text-xs text-muted-foreground">「{job.orderSummary}」</p>}
      <div className="mt-1.5 h-1 rounded bg-muted">
        <div className={cn('h-1 rounded', job.state === 'failed' ? 'bg-destructive' : 'bg-seal')} style={{ width: `${job.state === 'queued' ? 0 : job.progress}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {job.state === 'dispatched' || job.state === 'running'
          ? `生成中 · 已用 ${usedText(job.startedAt)}`
          : `${job.backend ?? '待分配'} · 等待 · ${etaText(job.etaSeconds)}`}
      </p>
    </article>
  )
}

export function QueueSection() {
  const queue = useQueueLive()
  const probe = useQueueProbe()
  const data = queue.data
  const backends = data?.backends ?? []
  const jobs = data?.jobs ?? []
  const offline = backends.length > 0 && backends.every((backend) => !backend.online)

  if (queue.live === 'down' && data === undefined) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
        <div className="flex flex-col items-center gap-3 text-center">
          <PlugBolt className="size-8 text-muted-foreground" />
          <p className="text-sm">还没读到队列，正在重连。</p>
          <Button variant="outline" onClick={queue.refresh}><RotateCw /> 重试</Button>
        </div>
      </div>
    )
  }

  if (data === undefined) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 px-4 py-4">
        <Skeleton className="h-20" />
        <Skeleton className="h-24" />
      </div>
    )
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        {queue.live === 'live' ? (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Dot tone="ok" /> 实时更新中</span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-warn"><Dot tone="warn" /> 实时连接已断开，正在自动重连，改用定时刷新</span>
        )}
        <Button size="sm" variant="outline" className="ml-auto h-7" onClick={queue.refresh}><RotateCw /> 手动刷新</Button>
      </div>

      {offline && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1">
            所有生成机器当前离线，排队的任务会在恢复后自动继续。{backends.map((backend) => `${backend.label}：${backend.reason ?? '连不上'}`).join('；')}。
          </span>
          <Button size="sm" variant="outline" className="h-7" disabled={probe.isPending} onClick={() => probe.mutate()}>
            <RotateCw className={probe.isPending ? 'animate-spin' : undefined} /> 立即重连
          </Button>
        </div>
      )}

      {backends.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <PlugBolt className="size-8 text-muted-foreground" />
          <p className="text-sm">尚未接入视频生成后端，暂时无法设计。</p>
        </div>
      ) : (
        <>
          {backends.length > 0 && (
            <div className="mb-4 grid gap-2 sm:grid-cols-2">
              {backends.map((backend) => (
                <div key={backend.id} className="rounded-lg border bg-card p-3 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{backend.label}</span>
                    <Tag>{backend.kind === 'image' ? '生图' : '视频'}</Tag>
                    <Tag tone={backend.online ? 'ok' : 'danger'}>{backend.online ? '在线' : '离线'}</Tag>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {backend.online
                      ? `在做 ${backend.running} · 排队 ${backend.queued}`
                      : `原因：${backend.reason ?? '连不上'}${backend.lastOnlineAt ? ` · 最后在线 ${formatRelative(backend.lastOnlineAt)}` : ' · 本次启动后没连上过'}`}
                  </p>
                  {!backend.online && (
                    <Button size="sm" variant="outline" className="mt-2 h-7" disabled={probe.isPending} onClick={() => probe.mutate()}>
                      <RotateCw className={probe.isPending ? 'animate-spin' : undefined} /> 立即重连
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          {jobs.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-14 text-center">
              <CircleCheck className="size-8 text-ok" />
              <p className="text-sm">当前队列空闲，现在提交无需排队。</p>
              <Button asChild><Link to="/pets/mint">去设计</Link></Button>
            </div>
          ) : (
            <>
              <h2 className="mb-2 text-sm font-medium">设计队列（{jobs.length}）</h2>
              <div className="space-y-2">
                {jobs.map((job) => <JobCard key={job.id} job={job} />)}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
