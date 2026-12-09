import { analyticsEventLabel } from '@cellar/shared'
import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { ArrowLeft } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Link } from 'react-router'
import { formatPercent } from '@/lib/format'

import { useCatalog, useExperimentMutations, useExperiments, useResults, type Experiment } from './data'

function CreateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const catalog = useCatalog()
  const { create } = useExperimentMutations()
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'experiment' | 'flag'>('experiment')
  const [audience, setAudience] = useState<'all' | 'admins'>('all')
  const [rollout, setRollout] = useState(100)
  const [variants, setVariants] = useState([{ name: 'control', weight: 50 }, { name: 'variant', weight: 50 }])
  const [metricEvent, setMetricEvent] = useState('task.finished')
  const [windowDays, setWindowDays] = useState(7)
  const [guardrail, setGuardrail] = useState('')
  const [starts, setStarts] = useState('')
  const [ends, setEnds] = useState('')
  const [error, setError] = useState('')
  const submit = (): void => {
    setError('')
    create.mutate(
      {
        key,
        name,
        kind,
        audience,
        rollout,
        variants,
        ...(kind === 'experiment' ? { primaryMetric: { type: 'conversion', event: metricEvent, windowDays } } : {}),
        ...(guardrail ? { guardrails: [{ type: 'rate', event: guardrail, denominator: 'task.started', windowDays }] } : {}),
        ...(starts ? { startsAt: new Date(starts).getTime() } : {}),
        ...(ends ? { endsAt: new Date(ends).getTime() } : {}),
      },
      { onSuccess: onClose, onError: (failure) => setError(String((failure as Error).message)) },
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>新建实验</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label htmlFor="exp-key">key</Label><Input id="exp-key" value={key} onChange={(event) => setKey(event.target.value)} placeholder="onboarding_v2" /></div>
            <div className="space-y-1"><Label htmlFor="exp-name">名字</Label><Input id="exp-name" value={name} onChange={(event) => setName(event.target.value)} /></div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1 text-xs text-muted-foreground">类型
              <select className="block h-9 w-full rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={kind} onChange={(event) => setKind(event.target.value as 'experiment' | 'flag')}>
                <option value="experiment">实验</option>
                <option value="flag">开关</option>
              </select>
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">给谁
              <select className="block h-9 w-full rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={audience} onChange={(event) => setAudience(event.target.value as 'all' | 'admins')}>
                <option value="all">所有人</option>
                <option value="admins">先给管理员</option>
              </select>
            </label>
            <div className="space-y-1"><Label htmlFor="exp-rollout">放量 %</Label><Input id="exp-rollout" type="number" min={0} max={100} value={rollout} onChange={(event) => setRollout(Number(event.target.value))} /></div>
          </div>
          <div className="space-y-2">
            <Label>分组和比例</Label>
            {variants.map((variant, index) => (
              <div key={index} className="flex gap-2">
                <Input value={variant.name} onChange={(event) => setVariants(variants.map((value, at) => (at === index ? { ...value, name: event.target.value } : value)))} />
                <Input type="number" min={1} className="w-24" value={variant.weight} onChange={(event) => setVariants(variants.map((value, at) => (at === index ? { ...value, weight: Number(event.target.value) } : value)))} />
                <Button variant="ghost" size="sm" disabled={variants.length <= 2} onClick={() => setVariants(variants.filter((_, at) => at !== index))}>删</Button>
              </div>
            ))}
            <Button variant="outline" size="sm" disabled={variants.length >= 4} onClick={() => setVariants([...variants, { name: `arm${variants.length}`, weight: 50 }])}>加一组</Button>
          </div>
          {kind === 'experiment' && (
            <div className="grid grid-cols-3 gap-2">
              <label className="col-span-2 space-y-1 text-xs text-muted-foreground">主要指标（事件）
                <select className="block h-9 w-full rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={metricEvent} onChange={(event) => setMetricEvent(event.target.value)}>
                  {(catalog.data?.events ?? []).map((event) => <option key={event.name} value={event.name}>{analyticsEventLabel(event.name)}</option>)}
                </select>
              </label>
              <div className="space-y-1"><Label htmlFor="exp-window">几天内</Label><Input id="exp-window" type="number" min={1} max={90} value={windowDays} onChange={(event) => setWindowDays(Number(event.target.value))} /></div>
            </div>
          )}
          <label className="block space-y-1 text-xs text-muted-foreground">护栏指标（失败率，可不填）
            <select className="block h-9 w-full rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={guardrail} onChange={(event) => setGuardrail(event.target.value)}>
              <option value="">无</option>
              <option value="task.failed">任务失败 / 任务开始</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label htmlFor="exp-start">开始</Label><Input id="exp-start" type="datetime-local" value={starts} onChange={(event) => setStarts(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="exp-end">结束</Label><Input id="exp-end" type="datetime-local" value={ends} onChange={(event) => setEnds(event.target.value)} /></div>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button disabled={create.isPending || key === '' || name === ''} onClick={submit}>建好</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ExperimentResultPage({ experimentKey }: { experimentKey: string }) {
  const results = useResults(experimentKey)
  const result = results.data?.result
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/admin/analytics/experiments"><ArrowLeft /> 实验</Link>
        </Button>
        <h2 className="text-sm font-medium">{result?.experiment.name ?? experimentKey}</h2>
      </div>
      {results.isPending ? <Skeleton className="h-40" /> : results.isError ? <ErrorState error={results.error} onRetry={() => void results.refetch()} /> : (
        <div className="space-y-3">
          {result!.srm.alarm && <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">分组比例偏了（SRM p={result!.srm.p.toExponential(2)}），先查分组或曝光丢失。</p>}
          {result!.caveat && <p className="text-sm text-muted-foreground">{result!.caveat}</p>}
          {result!.primary && <p className="text-xs text-muted-foreground">主要指标：{analyticsEventLabel(result!.primary.event)} · {result!.primary.windowDays} 天内</p>}
          <div className="overflow-x-auto rounded-lg border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>组</TableHead>
                  <TableHead className="text-right">人数</TableHead>
                  <TableHead className="hidden text-right md:table-cell">转化</TableHead>
                  <TableHead className="text-right">转化率</TableHead>
                  <TableHead className="text-right">相对提升</TableHead>
                  <TableHead className="hidden text-right md:table-cell">95% 区间</TableHead>
                  <TableHead className="hidden text-right lg:table-cell">p</TableHead>
                  <TableHead className="text-right">胜率</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result!.variants.map((row) => (
                  <TableRow key={row.name}>
                    <TableCell className="font-mono text-xs">{row.name}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{row.exposed}</TableCell>
                    <TableCell className="hidden text-right font-mono text-xs md:table-cell">{row.converters}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{formatPercent(row.rate * 100, 1)}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{row.lift === null ? '—' : formatPercent(row.lift * 100, 1)}</TableCell>
                    <TableCell className="hidden text-right font-mono text-xs md:table-cell">{(row.ci95[0] * 100).toFixed(1)} ~ {(row.ci95[1] * 100).toFixed(1)} 点</TableCell>
                    <TableCell className="hidden text-right font-mono text-xs lg:table-cell">{row.pValue.toFixed(3)}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{formatPercent(row.winProbability * 100)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {result!.variants.some((row) => row.guardrails.length > 0) && (
            <div className="text-xs text-muted-foreground">
              护栏：{result!.variants.map((row) => `${row.name} ${row.guardrails.map((guard) => `${guard.key.split('/').map(analyticsEventLabel).join(' ÷ ')} ${(guard.ratio * 100).toFixed(1)}%`).join('，')}`).join('；')}
            </div>
          )}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">怎么算的</summary>
            <p className="mt-1">{result!.method}</p>
          </details>
        </div>
      )}
    </div>
  )
}

function statusText(experiment: Experiment): string {
  return experiment.status === 'running' ? '进行中' : experiment.status === 'draft' ? '草稿' : '已停'
}

export function AnalyticsExperiments() {
  const experiments = useExperiments()
  const { status } = useExperimentMutations()
  const [creating, setCreating] = useState(false)
  if (experiments.isPending) return <Skeleton className="h-72" />
  if (experiments.isError) return <ErrorState error={experiments.error} onRetry={() => void experiments.refetch()} />
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button size="sm" onClick={() => setCreating(true)}>新建实验</Button></div>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>名字</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>分组</TableHead>
              <TableHead className="text-right">曝光</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {experiments.data.experiments.map((experiment) => (
              <TableRow key={experiment.id}>
                <TableCell>
                  <div className="text-sm">{experiment.name}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">{experiment.key} · {experiment.kind === 'flag' ? '开关' : '实验'}{experiment.audience === 'admins' ? ' · 仅管理员' : ''}</div>
                </TableCell>
                <TableCell className="text-xs">{statusText(experiment)}</TableCell>
                <TableCell className="font-mono text-[11px]">{experiment.variants.map((variant) => `${variant.name} ${variant.weight / 100}%`).join(' · ')}</TableCell>
                <TableCell className="text-right font-mono text-xs">{experiment.exposed}</TableCell>
                <TableCell className="text-right">
                  {experiment.status !== 'running'
                    ? <Button size="sm" variant="outline" onClick={() => status.mutate({ id: experiment.id, status: 'running' })}>开始</Button>
                    : <Button size="sm" variant="outline" onClick={() => status.mutate({ id: experiment.id, status: 'stopped' })}>停</Button>}
                  <Button size="sm" variant="ghost" className="ml-1" asChild>
                    <Link to={`/admin/analytics/experiments/${encodeURIComponent(experiment.key)}`}>结果</Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {experiments.data.experiments.length === 0 && <TableRow><TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">还没有实验。</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      <CreateDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}
