import { ChevronRight, Plus, Search } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AdminMachines } from '@/features/admin/machines'
import { AdminShell, adminPath } from '@/features/admin/shell'
import { formatTime } from '@/lib/format'

import {
  useActivities,
  useActivityAction,
  useAdminActivities,
  useAdminGrant,
  useAdminItemAction,
  useRevokeReuse,
  useAdminItems,
  useAdminOrderSteps,
  useAdminOrders,
  useCreateActivity,
  useSetTaxes,
  useTaxes,
} from './data'
import { petError, ITEM_STATE, KIND, ORDER_STATE, rewardText } from './labels'
import type { AdminActivity, AdminOrder, Item, TaxChange, TaxRate } from './types'
import { Mono, Tag } from './ui'

/** Same wording as the create dialog's options. */
const ACTIVITY_KIND: Record<string, string> = { checkin: '签到', daily_task: '每日任务', campaign: '限时活动', invite: '邀请' }
const ACTIVITY_PERIOD: Record<string, string> = { once: '一次', daily: '每天' }

type RewardDraft = { type: 'credits' | 'potion' | 'pet'; amount: string; tradable: boolean; ref: string }

function CreateActivityDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const create = useCreateActivity()
  const activities = useActivities()
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState('campaign')
  const [period, setPeriod] = useState<'daily' | 'once'>('once')
  const [condition, setCondition] = useState('')
  const [autoGrant, setAutoGrant] = useState(false)
  const [endsAt, setEndsAt] = useState('')
  const [rewards, setRewards] = useState<RewardDraft[]>([{ type: 'credits', amount: '1', tradable: true, ref: '' }])
  const [error, setError] = useState('')

  const update = (index: number, patch: Partial<RewardDraft>): void =>
    setRewards((list) => list.map((reward, i) => (i === index ? { ...reward, ...patch } : reward)))

  const submit = (): void => {
    setError('')
    const body = {
      title: title.trim(),
      kind,
      period,
      ...(condition ? { condition } : {}),
      autoGrant,
      startsAt: Date.now(),
      ...(endsAt ? { endsAt: Date.parse(endsAt) } : {}),
      rewards: rewards.map((reward) => {
        if (reward.type === 'credits') return { type: 'credits', amount: Number(reward.amount), tradable: reward.tradable }
        if (reward.type === 'potion') return { type: 'potion', transformId: reward.ref.trim() }
        return { type: 'pet', characterId: reward.ref.trim() }
      }),
    }
    create.mutate(body, {
      onSuccess: () => {
        onOpenChange(false)
        setTitle('')
        toast.success('活动已创建')
      },
      onError: (failure) => setError(petError(failure).hint),
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>新建活动</DialogTitle>
          <DialogDescription>奖励发放以后不能撤回；引用用户设计时受 10 份限量限制。</DialogDescription>
        </DialogHeader>
        <div className="space-y-2.5">
          <Input placeholder="标题" value={title} onChange={(event) => setTitle(event.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="checkin">签到</SelectItem>
                <SelectItem value="daily_task">每日任务</SelectItem>
                <SelectItem value="campaign">限时活动</SelectItem>
                <SelectItem value="invite">邀请</SelectItem>
              </SelectContent>
            </Select>
            <Select value={period} onValueChange={(value) => setPeriod(value as 'daily' | 'once')}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="once">一次</SelectItem>
                <SelectItem value="daily">每天</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Select value={condition || 'none'} onValueChange={(value) => setCondition(value === 'none' ? '' : value)}>
            <SelectTrigger><SelectValue placeholder="条件" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">无条件的</SelectItem>
              <SelectItem value="message_today">今天发过消息</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex items-center gap-2 text-sm">
            <Switch checked={autoGrant} onCheckedChange={setAutoGrant} /> 自动发放（不用点领取）
          </div>
          <div>
            <label className="text-xs text-muted-foreground">结束时间（可空）</label>
            <Input type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} />
          </div>
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">奖励</p>
            {rewards.map((reward, index) => (
              <div key={index} className="flex items-center gap-1.5 rounded-md border p-1.5">
                <Select value={reward.type} onValueChange={(value) => update(index, { type: value as RewardDraft['type'] })}>
                  <SelectContent>
                    <SelectItem value="credits">点数</SelectItem>
                    <SelectItem value="potion">药水</SelectItem>
                    <SelectItem value="pet">噜噜</SelectItem>
                  </SelectContent>
                </Select>
                {reward.type === 'credits' && (
                  <>
                    <Input className="h-8 w-20" inputMode="numeric" value={reward.amount} onChange={(event) => update(index, { amount: event.target.value })} />
                    <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={reward.tradable} onChange={(event) => update(index, { tradable: event.target.checked })} /> 可交易</label>
                  </>
                )}
                {(reward.type === 'potion' || reward.type === 'pet') && (
                  <Input className="h-8 flex-1" placeholder={reward.type === 'potion' ? '药水编号' : '角色编号'} value={reward.ref} onChange={(event) => update(index, { ref: event.target.value })} />
                )}
                <Button size="sm" variant="ghost" className="h-8" onClick={() => setRewards((list) => list.filter((_, i) => i !== index))}>删</Button>
              </div>
            ))}
            <Button
              onClick={() => setRewards((list) => [...list, { type: 'credits', amount: '1', tradable: true, ref: '' }])}
              variant="outline"
            >
              <Plus /> 加一项
            </Button>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
          {activities.data && <p className="text-[11px] text-muted-foreground">现在有 {activities.data.length} 个进行中的活动。</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={title.trim() === '' || create.isPending} onClick={submit}>
            {create.isPending && <Spinner />} 创建
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ActivitiesTab() {
  const activities = useAdminActivities()
  const action = useActivityAction()
  const [create, setCreate] = useState(false)
  const [granting, setGranting] = useState<AdminActivity | null>(null)
  const [ending, setEnding] = useState<AdminActivity | null>(null)
  const [result, setResult] = useState('')


function isEnded(activity: AdminActivity): boolean {
  return activity.status === 'ended' || (activity.endsAt !== null && Date.parse(activity.endsAt) <= Date.now())
}
  const grant = (activity: AdminActivity): void => {
    action.mutate(
      { id: activity.id, action: 'grant-all' },
      {
        onSuccess: (body) => {
          setGranting(null)
          setResult(`已发放给 ${body.granted ?? 0} 人，跳过已领取 ${body.skipped ?? 0} 人`)
        },
        onError: (error) => toast.error(petError(error).title),
      },
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Button size="sm" onClick={() => setCreate(true)}><Plus /> 新建活动</Button>
      </div>
      {result && <p className="rounded-md border border-ok/40 bg-ok/5 px-3 py-2 text-xs text-ok">{result}</p>}
      {activities.isPending && <Skeleton className="h-40" />}
      {activities.isError && <ErrorState error={activities.error} onRetry={() => void activities.refetch()} />}
      {activities.data?.map((activity) => (
        <article key={activity.id} className="rounded-lg border bg-card p-3 text-sm">
          <div className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <Tag tone={isEnded(activity) ? 'muted' : 'ok'}>{isEnded(activity) ? '已结束' : '进行中'}</Tag>
              <span className="font-medium">{activity.title}</span>
              <Tag>{ACTIVITY_KIND[activity.kind] ?? activity.kind}</Tag>
              <Tag>{ACTIVITY_PERIOD[activity.period] ?? activity.period}</Tag>
              {activity.autoGrant && <Tag tone="info">自动</Tag>}
            </div>
            <Mono className="shrink-0 pt-0.5 text-xs text-muted-foreground">{activity.claims} 人领过</Mono>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{activity.rewards.map(rewardText).join('、')} · 建于 {formatTime(activity.startsAt)}</p>
          <div className="mt-2 flex gap-1.5">
            {!isEnded(activity) && (
              <>
                <Button size="sm" variant="outline" className="h-7" onClick={() => setGranting(activity)}>发给全体</Button>
                <Button size="sm" variant="outline" className="h-7" onClick={() => setEnding(activity)}>结束活动</Button>
              </>
            )}
          </div>
        </article>
      ))}
      <CreateActivityDialog open={create} onOpenChange={setCreate} />
      <AlertDialog open={Boolean(granting)} onOpenChange={(open) => !open && setGranting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>发给所有注册用户？</AlertDialogTitle>
            <AlertDialogDescription>
              会发给 <Mono>{granting?.grantTargets ?? 0}</Mono> 人，已经领过的自动跳过。发出去不能收回。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => granting && grant(granting)} disabled={action.isPending}>发给全体</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={Boolean(ending)} onOpenChange={(open) => !open && setEnding(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>结束「{ending?.title}」？</AlertDialogTitle>
            <AlertDialogDescription>结束后用户不能再领取，已经领到的保留。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                ending &&
                action.mutate(
                  { id: ending.id, action: 'end' },
                  { onSuccess: () => setEnding(null), onError: (error) => toast.error(petError(error).title) },
                )
              }
            >
              结束活动
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function FreezeTab() {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [operator, setOperator] = useState('user')
  const items = useAdminItems(q, status, operator)
  const act = useAdminItemAction()
  const revoke = useRevokeReuse()
  const [pending, setPending] = useState<Item | null>(null)

  const run = (item: Item): void => {
    const action = item.status === 'frozen' ? 'unfreeze' : 'freeze'
    act.mutate(
      { id: item.id, action },
      {
        onSuccess: () => {
          setPending(null)
          toast.success(action === 'freeze' ? '已冻结' : '已解冻')
        },
        onError: (error) => toast.error(petError(error).title),
      },
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="作品编号或名称" value={q} onChange={(event) => setQ(event.target.value)} />
        </div>
        <Select value={status || 'all'} onValueChange={(value) => setStatus(value === 'all' ? '' : value)}>
          <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="active">正常</SelectItem>
            <SelectItem value="frozen">已冻结</SelectItem>
            <SelectItem value="retired">已下架</SelectItem>
          </SelectContent>
        </Select>
        <Select value={operator} onValueChange={setOperator}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="user">只看用户设计的</SelectItem>
            <SelectItem value="platform">只看平台默认</SelectItem>
            <SelectItem value="all">全部来源</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {items.isPending && <Skeleton className="h-32" />}
      {items.isError && <ErrorState error={items.error} onRetry={() => void items.refetch()} />}
      {items.data?.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">没有匹配的作品。</p>}
      {items.data?.map((item) => {
        const state = ITEM_STATE(item)
        return (
          <article key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm">
            <Mono className="shrink-0 text-xs text-muted-foreground">{item.id}</Mono>
            <Tag>{KIND[item.kind]}</Tag>
            <Tag tone={state.tone}>{state.text}</Tag>
            <span className="min-w-0 flex-1 truncate">{item.manifest.name}</span>
            <span className="max-w-[40%] min-w-0 truncate text-xs text-muted-foreground">@{item.operatorName ?? item.operatorId.slice(0, 8)} · 已发 {item.issued}</span>
            {item.kind === 'transform' && (
              <Button size="sm" variant="ghost" className="h-7" disabled={revoke.isPending} onClick={() => revoke.mutate(item.id, { onSuccess: (body) => toast.success(`作废了 ${body.stale} 条复用`), onError: (error) => toast.error(petError(error).title) })}>
                作废复用
              </Button>
            )}
            <Button size="sm" variant={item.status === 'frozen' ? 'outline' : 'default'} className="h-7" onClick={() => setPending(item)}>
              {item.status === 'frozen' ? '解冻作品' : '冻结作品'}
            </Button>
          </article>
        )
      })}
      <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.status === 'frozen' ? '解冻' : '冻结'} {pending?.id}？</AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.status === 'frozen'
                ? '解冻只恢复作品定义，已停用的噜噜和药水不会复活。'
                : '冻结后立刻下架，所有已发出的噜噜和没喝的药水都会被停用，喝过的动作片段也会撤下；解冻也不会复活它们。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => pending && run(pending)} disabled={act.isPending}>确认</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function GrantTab() {
  const grant = useAdminGrant()
  const [username, setUsername] = useState('')
  const [amount, setAmount] = useState('')
  const [tradable, setTradable] = useState(true)
  const [confirm, setConfirm] = useState(false)
  const [result, setResult] = useState<{ username: string; tradable: number; bound: number } | null>(null)
  const [error, setError] = useState('')
  const value = Number(amount)
  const submit = (): void => {
    setError('')
    grant.mutate(
      { username: username.trim(), amount: value, tradable },
      {
        onSuccess: (body) => {
          setConfirm(false)
          setResult({ username: body.username, tradable: body.tradable, bound: body.bound })
          setAmount('')
        },
        onError: (failure) => setError(petError(failure).hint),
      },
    )
  }
  return (
    <div className="max-w-md space-y-3">
      <Input placeholder="用户名" value={username} onChange={(event) => setUsername(event.target.value)} />
      <Input inputMode="numeric" placeholder="点数" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={tradable} onChange={(event) => setTradable(event.target.checked)} />
        进可交易账户；不勾选只进不可交易账户
      </label>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <Button disabled={username.trim() === '' || !Number.isInteger(value) || value < 1} onClick={() => setConfirm(true)}>确认发放</Button>
      {result && <p className="rounded-md border border-ok/40 bg-ok/5 px-3 py-2 text-xs text-ok">已向 {result.username} 发放。他现在可交易 {result.tradable} 点数、不可交易 {result.bound} 点数。</p>}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>给 {username} 发放 {value} 点数？</AlertDialogTitle>
            <AlertDialogDescription>发放后不可撤回，会记进流水和账本来源。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={submit} disabled={grant.isPending}>发放</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function OrderLog({ order }: { order: AdminOrder }) {
  const steps = useAdminOrderSteps(order.id)
  return (
    <div className="space-y-2 rounded-md border bg-background p-3 text-xs">
      {steps.isPending && <Skeleton className="h-16" />}
      {steps.isError && <ErrorState error={steps.error} onRetry={() => void steps.refetch()} compact />}
      {steps.data?.steps.map((step) => (
        <div key={step.seq} className="rounded border bg-card p-2">
          <p className="flex items-center justify-between gap-2 font-medium">
            <span className="min-w-0">#{step.seq} {step.step}</span>
            <Mono className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{new Date(step.at).toLocaleString('zh-CN')}</Mono>
          </p>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[10px] text-muted-foreground">in: {JSON.stringify(step.input)}</pre>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[10px]">out: {JSON.stringify(step.output)}</pre>
        </div>
      ))}
      {steps.data?.jobs.map((job, index) => (
        <div key={`${job.action}-${index}`} className="rounded border bg-card p-2">
          <p className="flex flex-wrap items-center gap-2">
            <span>{job.action}</span>
            <Tag tone={job.state === 'failed' ? 'danger' : 'muted'}>{job.state}</Tag>
            {job.backend && <Tag>{job.backend}</Tag>}
            {job.durationMs !== null && <Mono className="text-[10px] text-muted-foreground">{Math.round(job.durationMs / 1000)} 秒</Mono>}
          </p>
          {job.error && <p className="mt-1 text-destructive">{job.error}（{job.errorCategory}）</p>}
        </div>
      ))}
    </div>
  )
}

function LogTab() {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const orders = useAdminOrders(q, status)
  const [open, setOpen] = useState('')
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="单号、用户名或描述" value={q} onChange={(event) => setQ(event.target.value)} />
        </div>
        <Select value={status || 'all'} onValueChange={(value) => setStatus(value === 'all' ? '' : value)}>
          <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="drafting">生成中</SelectItem>
            <SelectItem value="review">待确认</SelectItem>
            <SelectItem value="minted">已设计</SelectItem>
            <SelectItem value="abandoned">已放弃</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {orders.isPending && <Skeleton className="h-32" />}
      {orders.isError && <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />}
      {orders.data?.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">没有匹配的设计单。</p>}
      {orders.data?.map((order) => {
        const state = ORDER_STATE[order.status] ?? { text: order.status, tone: 'muted' }
        const expanded = open === order.id
        return (
          <article key={order.id} className="rounded-lg border bg-card p-3 text-sm">
            <button type="button" className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => setOpen(expanded ? '' : order.id)}>
              <ChevronRight className={`size-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} />
              <Mono className="shrink-0 text-[11px] text-muted-foreground">{order.id.slice(0, 8)}</Mono>
              <Tag>{KIND[order.kind]}</Tag>
              <Tag tone={state.tone}>{state.text}</Tag>
              <span className="min-w-0 flex-1 truncate">{order.summary ?? order.request.name ?? ''}</span>
              <span className="max-w-[40%] min-w-0 truncate text-xs text-muted-foreground">@{order.username ?? order.userId.slice(0, 8)}</span>
              <Mono className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground">{formatTime(order.createdAt)}</Mono>
            </button>
            {order.error && <p className="mt-1 text-xs text-destructive">{order.error}</p>}
            {expanded && <div className="mt-2"><OrderLog order={order} /></div>}
          </article>
        )
      })}
    </div>
  )
}

function RateRow({ rate, editing, amount, onAmount }: { rate: TaxRate; editing: boolean; amount: string; onAmount: (value: string) => void }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-16 text-muted-foreground">{rate.slot} 秒内</span>
      {editing ? (
        <>
          <Input
            inputMode="numeric"
            className="h-8 w-20"
            value={amount}
            onChange={(event) => onAmount(event.target.value)}
            aria-label={`${rate.kind} ${rate.slot} 秒税额`}
          />
          <span className="text-xs text-muted-foreground">点</span>
        </>
      ) : (
        <span className="font-medium tabular-nums">{rate.amount} 点数</span>
      )}
    </div>
  )
}

function TaxTab() {
  const taxes = useTaxes()
  const save = useSetTaxes()
  const [editing, setEditing] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  if (taxes.isPending) return <Skeleton className="h-48" />
  if (taxes.isError) return <ErrorState error={taxes.error} onRetry={() => void taxes.refetch()} />
  const rates = taxes.data.rates
  const key = (rate: TaxRate): string => `${rate.kind}-${rate.slot}`
  const changed = rates.filter((rate) => drafts[key(rate)] !== undefined && Number(drafts[key(rate)]) !== rate.amount)
  const valid = changed.every((rate) => Number.isInteger(Number(drafts[key(rate)])) && Number(drafts[key(rate)]) >= 0)
  const start = (): void => {
    setDrafts(Object.fromEntries(rates.map((rate) => [key(rate), String(rate.amount)])))
    setEditing(true)
  }
  const submit = (): void => {
    save.mutate(
      changed.map((rate) => ({ kind: rate.kind, slot: rate.slot, amount: Number(drafts[key(rate)]) })),
      {
        onSuccess: () => { setEditing(false); toast.success(`改了 ${changed.length} 档`) },
        onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }),
      },
    )
  }
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">即时生效。</p>
        {!editing && <Button size="sm" variant="outline" className="h-7" onClick={start}>编辑</Button>}
      </div>
      {(['character', 'transform'] as const).map((kind) => (
        <section key={kind} className="space-y-1.5">
          <h3 className="text-sm font-medium">{kind === 'character' ? '角色' : '药水'}</h3>
          {rates.filter((rate) => rate.kind === kind).map((rate) => (
            <RateRow
              key={key(rate)}
              rate={rate}
              editing={editing}
              amount={drafts[key(rate)] ?? String(rate.amount)}
              onAmount={(value) => setDrafts((current) => ({ ...current, [key(rate)]: value }))}
            />
          ))}
        </section>
      ))}
      {editing && (
        <div className="flex gap-2">
          <Button size="sm" disabled={changed.length === 0 || !valid || save.isPending} onClick={submit}>
            {save.isPending && <Spinner />} 保存全部
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>取消</Button>
        </div>
      )}
      <section>
        <h3 className="mb-1 text-sm font-medium">修改记录</h3>
        <div className="space-y-1 text-xs text-muted-foreground">
          {taxes.data.changes.length === 0 && <p>还没有改过。</p>}
          {taxes.data.changes.map((change: TaxChange) => (
            <p key={change.seq}>
              {formatTime(change.effectiveAt)} · {change.kind === 'character' ? '角色' : '药水'} {change.slot} 秒内：{change.oldAmount} → {change.newAmount} 点数
            </p>
          ))}
        </div>
      </section>
    </div>
  )
}

export function AdminPetsPage() {
  const navigate = useNavigate()
  return (
    <AdminShell section="pets" onSection={(value) => navigate(adminPath(value))}>
      <h1 className="mb-3 text-base font-medium">噜噜管理</h1>
      <Tabs defaultValue="activities">
        <TabsList className="scroll-hint-x max-w-full justify-start [&>button]:flex-none">
          <TabsTrigger value="activities">活动管理</TabsTrigger>
          <TabsTrigger value="freeze">作品冻结</TabsTrigger>
          <TabsTrigger value="grant">发放点数</TabsTrigger>
          <TabsTrigger value="log">设计日志</TabsTrigger>
          <TabsTrigger value="tax">算力税</TabsTrigger>
          <TabsTrigger value="machines">扭蛋机</TabsTrigger>
        </TabsList>
        <TabsContent value="activities" className="mt-3"><ActivitiesTab /></TabsContent>
        <TabsContent value="freeze" className="mt-3"><FreezeTab /></TabsContent>
        <TabsContent value="grant" className="mt-3"><GrantTab /></TabsContent>
        <TabsContent value="log" className="mt-3"><LogTab /></TabsContent>
        <TabsContent value="tax" className="mt-3"><TaxTab /></TabsContent>
        <TabsContent value="machines" className="mt-3"><AdminMachines /></TabsContent>
      </Tabs>
    </AdminShell>
  )
}
