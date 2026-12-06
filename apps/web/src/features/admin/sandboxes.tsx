import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Server, Sliders } from '@/components/icons'
import { useEffect, useState } from 'react'
import { Line, LineChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatBytes, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'

import { CHART_WINDOW, isWarm, useAdminUsers, useSandboxes, useSandboxHistory, type Sample, type SandboxRow } from './data'

const TIER_TONE: Record<string, string> = {
  L0: 'border-muted-foreground/30 text-muted-foreground',
  L1: 'border-info/40 text-info',
  L2: 'border-seal/40 text-seal',
}

const STATE_COPY: Record<string, string> = {
  running: '运行中',
  ready: '就绪',
  busy: '忙',
  idle: '空闲',
  paused: '已暂停',
  warm: '预热',
  creating: '创建中',
  stopping: '回收中',
}

function Spark({ samples, field, className }: { samples: Sample[] | undefined; field: 'cpu' | 'mem'; className?: string }) {
  if (!samples || samples.length < 2) return <span className="inline-block h-5 w-16" />
  const values = samples.map((s) => s[field])
  const max = Math.max(1, ...values)
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 64},${20 - (v / max) * 18}`).join(' ')
  return (
    <svg viewBox="0 0 64 20" className={cn('h-5 w-16', className)} preserveAspectRatio="none" aria-hidden>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.3" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

const detailChart = {
  cpu: { label: 'CPU', color: 'var(--chart-1)' },
  mem: { label: '内存 MB', color: 'var(--chart-3)' },
} satisfies ChartConfig

function ResizeDialog({ row, onClose }: { row: SandboxRow | null; onClose: () => void }) {
  const client = useQueryClient()
  const [cpu, setCpu] = useState('')
  const [memory, setMemory] = useState('')
  useEffect(() => {
    if (row) {
      setCpu(String(row.cpu ?? ''))
      setMemory(String(row.memoryMb ?? ''))
    }
  }, [row])
  const resize = useMutation({
    mutationFn: () =>
      api<unknown>(`/api/admin/sandboxes/${encodeURIComponent(row?.sandboxId ?? '')}/resize`, {
        method: 'POST',
        body: { cpu: Number(cpu), memoryMb: Number(memory) },
      }),
    onSuccess: () => {
      toast.success('已调整资源')
      void client.invalidateQueries({ queryKey: ['admin'] })
      onClose()
    },
    onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
  })
  return (
    <Dialog open={!!row} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>调整资源</DialogTitle>
        </DialogHeader>
        <p className="font-mono text-xs text-muted-foreground">
          {row?.tier} · {row?.sandboxId}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="cpu">CPU（核）</Label>
            <Input id="cpu" type="number" min={1} step={1} value={cpu} onChange={(e) => setCpu(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mem">内存（MB）</Label>
            <Input id="mem" type="number" min={256} step={256} value={memory} onChange={(e) => setMemory(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => resize.mutate()} disabled={resize.isPending || !Number.isInteger(Number(cpu)) || !(Number(cpu) >= 1) || !(Number(memory) >= 256)}>
            {resize.isPending && <Spinner />} 应用
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SandboxesSection() {
  const sandboxes = useSandboxes()
  const users = useAdminUsers()
  const history = useSandboxHistory(sandboxes.data?.rows, sandboxes.dataUpdatedAt)
  const [selected, setSelected] = useState<string | null>(null)
  const [resizing, setResizing] = useState<SandboxRow | null>(null)

  if (sandboxes.isPending) return <Skeleton className="h-64" />
  if (sandboxes.isError) return <ErrorState error={sandboxes.error} onRetry={() => void sandboxes.refetch()} />
  // Sandboxes doing work first; the warm pool is spare capacity.
  const rows = [...sandboxes.data.rows].sort((a, b) => Number(isWarm(a)) - Number(isWarm(b)))
  const nameOf = (row: SandboxRow): string => {
    if (row.username) return row.username
    const user = users.data?.find((u) => u.id === row.userId)
    if (user) return user.displayName || user.username
    if (!row.userId) return '—'
    return users.data ? `不在用户列表里 · ${row.userId.slice(0, 8)}` : row.userId.slice(0, 8)
  }
  const active =
    rows.find((r) => r.sandboxId === selected) ?? rows.find((r) => r.tier !== 'L0' && !isWarm(r)) ?? rows.find((r) => r.tier !== 'L0') ?? rows[0] ?? null
  const samples = active ? (history[active.sandboxId] ?? []) : []
  const cpuTop = Math.max(10, Math.ceil(Math.max(0, ...samples.map((p) => p.cpu)) / 10) * 10)

  if (rows.length === 0) {
    return (
      <Empty className="rounded-lg border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Server />
          </EmptyMedia>
          <EmptyTitle>现在没有沙箱在运行</EmptyTitle>
          <EmptyDescription>有任务用到执行环境时，这里会实时出现。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-14">层级</TableHead>
              <TableHead>用户 / 任务</TableHead>
              <TableHead className="text-right">CPU</TableHead>
              <TableHead className="hidden md:table-cell" />
              <TableHead className="text-right">内存</TableHead>
              <TableHead className="hidden md:table-cell" />
              <TableHead className="text-right">时长</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const memMb = (row.memoryBytes ?? 0) / 1024 / 1024
              const memPct = row.memoryMb ? (memMb / row.memoryMb) * 100 : 0
              return (
                <TableRow
                  key={row.sandboxId}
                  data-state={active?.sandboxId === row.sandboxId ? 'selected' : undefined}
                  className="cursor-pointer"
                  onClick={() => setSelected(row.sandboxId)}
                >
                  <TableCell>
                    <span className={cn('rounded border px-1.5 py-px font-mono text-[11px]', TIER_TONE[row.tier] ?? '')}>{row.tier}</span>
                  </TableCell>
                  <TableCell className="max-w-48">
                    {isWarm(row) ? (
                      <div className="text-sm text-muted-foreground">预热待命</div>
                    ) : (
                      <>
                        <div className="truncate text-sm">{nameOf(row)}</div>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">{row.taskId ? row.taskId.slice(0, 8) : '—'}</div>
                      </>
                    )}
                  </TableCell>
                  {/* L0 runs inside the executor process: it has no CPU or memory of its own to show. */}
                  {row.tier === 'L0' ? (
                    <>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">—</TableCell>
                      <TableCell className="hidden md:table-cell" />
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">—</TableCell>
                      <TableCell className="hidden md:table-cell" />
                    </>
                  ) : (
                    <>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {(row.cpuPercent ?? 0).toFixed(0)}%<span className="text-muted-foreground"> / {row.cpu ?? '—'} 核</span>
                      </TableCell>
                      <TableCell className="hidden text-seal md:table-cell">
                        <Spark samples={history[row.sandboxId]} field="cpu" />
                      </TableCell>
                      <TableCell className={cn('text-right font-mono text-xs tabular-nums', memPct > 90 && 'text-destructive')}>
                        {formatBytes(row.memoryBytes ?? 0)}
                        <span className="text-muted-foreground"> / {row.memoryMb ? formatBytes(row.memoryMb * 1024 * 1024) : '—'}</span>
                      </TableCell>
                      <TableCell className="hidden text-info md:table-cell">
                        <Spark samples={history[row.sandboxId]} field="mem" />
                      </TableCell>
                    </>
                  )}
                  <TableCell className="text-right font-mono text-xs">{formatDuration(row.ageMs)}</TableCell>
                  <TableCell className="text-xs">{row.paused ? '已暂停' : (STATE_COPY[row.state] ?? row.state)}</TableCell>
                  <TableCell>
                    {/* L0 runs in-process with no container to resize; warm ones have no task yet. */}
                    {row.tier !== 'L0' && !isWarm(row) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        aria-label="调整资源"
                        onClick={(e) => {
                          e.stopPropagation()
                          setResizing(row)
                        }}
                      >
                        <Sliders />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      {active && (
        <div className="rounded-lg border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">资源曲线</span>
            <span className={cn('rounded border px-1.5 py-px font-mono text-[11px]', TIER_TONE[active.tier] ?? '')}>{active.tier}</span>
            <span className="font-mono text-xs text-muted-foreground">{active.sandboxId}</span>
            <span className="flex-1" />
            <span className="font-mono text-[11px] text-muted-foreground">打开本页后开始记录</span>
          </div>
          <ChartContainer config={detailChart} className="aspect-auto h-56 w-full">
            <LineChart data={samples} margin={{ left: 0, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={CHART_WINDOW} allowDataOverflow hide />
              {/* Whole-number ticks: an idle sandbox otherwise gets axes like 0.025%. Memory runs up to its limit. */}
              <YAxis
                yAxisId="cpu"
                width={40}
                domain={[0, cpuTop]}
                ticks={[0, cpuTop / 2, cpuTop]}
                tickFormatter={(v: number) => `${v}%`}
                tickLine={false}
                axisLine={false}
                fontSize={11}
              />
              <YAxis
                yAxisId="mem"
                orientation="right"
                width={48}
                domain={[0, active.memoryMb ? active.memoryMb : 'auto']}
                ticks={active.memoryMb ? [0, 1, 2, 3, 4].map((q) => (active.memoryMb! * q) / 4) : undefined}
                tickFormatter={(v: number) => (v >= 1024 ? `${(v / 1024).toFixed(v % 1024 ? 1 : 0)}G` : `${Math.round(v)}M`)}
                tickLine={false}
                axisLine={false}
                fontSize={11}
              />
              <ChartTooltip content={<ChartTooltipContent hideLabel />} />
              <Line yAxisId="cpu" dataKey="cpu" type="monotone" stroke="var(--color-cpu)" strokeWidth={1.6} dot={false} isAnimationActive={false} />
              <Line yAxisId="mem" dataKey="mem" type="monotone" stroke="var(--color-mem)" strokeWidth={1.6} dot={false} isAnimationActive={false} />
            </LineChart>
          </ChartContainer>
        </div>
      )}
      <ResizeDialog row={resizing} onClose={() => setResizing(null)} />
    </div>
  )
}
