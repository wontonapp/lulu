import { analyticsEventLabel, describeAnalyticsEvent } from '@cellar/shared'
import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

import { useCatalog, useFunnel } from './data'

const PRESETS: { key: string; label: string }[] = [
  { key: 'onboarding', label: '新手引导' },
  { key: 'first_task', label: '第一个任务' },
]

const DEFAULT_STEPS = ['auth.register', 'onboarding.step', 'message.sent', 'task.started', 'task.finished']

export function AnalyticsFunnel() {
  const catalog = useCatalog()
  const [mode, setMode] = useState<'preset' | 'custom'>('preset')
  const [preset, setPreset] = useState('onboarding')
  const [steps, setSteps] = useState(DEFAULT_STEPS)
  const [days, setDays] = useState(14)
  const [withinHours, setWithinHours] = useState(24)
  const funnel = useFunnel(days, withinHours, mode === 'custom' ? steps.map((event) => ({ event })) : null, mode === 'preset' ? preset : undefined)

  const first = funnel.data?.steps[0]?.users ?? 0
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex rounded-md border p-0.5">
          <Button size="sm" variant={mode === 'preset' ? 'secondary' : 'ghost'} onClick={() => setMode('preset')}>预置</Button>
          <Button size="sm" variant={mode === 'custom' ? 'secondary' : 'ghost'} onClick={() => setMode('custom')}>自己拼</Button>
        </div>
        {mode === 'preset' ? (
          <label className="space-y-1 text-xs text-muted-foreground">
            漏斗
            <select className="block h-8 rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={preset} onChange={(event) => setPreset(event.target.value)}>
              {PRESETS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </label>
        ) : (
          <label className="space-y-1 text-xs text-muted-foreground">
            窗口
            <select className="block h-8 rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={days} onChange={(event) => setDays(Number(event.target.value))}>
              {[7, 14, 30, 90].map((value) => <option key={value} value={value}>{value} 天</option>)}
            </select>
          </label>
        )}
        <label className="space-y-1 text-xs text-muted-foreground">
          每一步限时
          <select className="block h-8 rounded-md border border-input bg-card dark:bg-muted px-2 text-sm text-foreground" value={withinHours} onChange={(event) => setWithinHours(Number(event.target.value))}>
            {[1, 6, 24, 72].map((value) => <option key={value} value={value}>{value} 小时</option>)}
          </select>
        </label>
      </div>

      {mode === 'custom' && (
        <div className="space-y-2 rounded-lg border bg-card p-3">
          {steps.map((step, index) => (
            <div key={index} className="flex items-center gap-2">
              <span className="w-4 text-xs text-muted-foreground">{index + 1}</span>
              <select
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-card dark:bg-muted px-2 text-sm"
                value={step}
                onChange={(event) => setSteps(steps.map((value, at) => (at === index ? event.target.value : value)))}
              >
                {(catalog.data?.events ?? []).map((event) => <option key={event.name} value={event.name}>{analyticsEventLabel(event.name)}</option>)}
              </select>
              <Button size="sm" variant="ghost" disabled={steps.length <= 2} onClick={() => setSteps(steps.filter((_, at) => at !== index))}>删</Button>
            </div>
          ))}
          <Button size="sm" variant="outline" disabled={steps.length >= 6} onClick={() => setSteps([...steps, steps.at(-1) ?? 'page.view'])}>加一步</Button>
        </div>
      )}

      {funnel.isPending ? <Skeleton className="h-48" /> : funnel.isError ? <ErrorState error={funnel.error} onRetry={() => void funnel.refetch()} /> : (
        <div className="space-y-2">
          {funnel.data.steps.map((row, index) => (
            <div key={index} className="rounded-lg border bg-card p-3">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 text-xs">{describeAnalyticsEvent(row.step.event, row.step.props ? JSON.stringify(row.step.props) : null)}</span>
                <span className="shrink-0 font-mono whitespace-nowrap tabular-nums">
                  {row.users}
                  {index > 0 && first > 0 && <span className="ml-1 text-xs text-muted-foreground">（-{Math.round((row.dropped / Math.max(1, funnel.data.steps[index - 1]!.users)) * 100)}%）</span>}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-foreground/60" style={{ width: `${first === 0 ? 0 : Math.round((row.users / first) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
