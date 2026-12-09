import { Scroll } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useState } from 'react'
import { Link } from 'react-router'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useMe } from '@/features/auth/session'
import { useNow } from '@/hooks/use-now'
import { formatDuration, formatRelative, formatTime } from '@/lib/format'

import { useBountyAction, useBounties, useCreateBounty, useCredits, useRejectDelivery, useSettleBounty } from './data'
import { BOUNTY_STATE, petError } from './labels'
import type { Bounty, BountyDelivery } from './types'
import { Mono, Tag } from './ui'

const DELIVERABLE = /^ZING-[CT]-\d{6}$/

function PublishDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const credits = useCredits()
  const create = useCreateBounty()
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const value = Number(amount)
  const balance = credits.data?.tradable ?? 0
  const submit = (): void => {
    setError('')
    create.mutate(
      { title: title.trim(), credits: value },
      {
        onSuccess: () => {
          onOpenChange(false)
          setTitle('')
          setAmount('')
          toast.success('悬赏已发布，赏金已托管')
        },
        onError: (failure) => setError(petError(failure).hint),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>发布悬赏</DialogTitle>
        </DialogHeader>
        <Input placeholder="想要什么，例如：5 秒打哈欠伸懒腰" value={title} onChange={(event) => setTitle(event.target.value)} />
        <Input inputMode="numeric" placeholder="赏金点数" value={amount} onChange={(event) => setAmount(event.target.value)} />
        <p className="text-xs text-muted-foreground">可交易点数 {balance}</p>
        {value > balance && <p className="text-xs text-destructive">可交易点数不足（不可交易点数不能用于悬赏）</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={title.trim() === '' || !Number.isInteger(value) || value < 1 || value > balance || create.isPending} onClick={submit}>
            {create.isPending && <Spinner />} 发布
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeliverDialog({ bounty, open, onOpenChange }: { bounty: Bounty; open: boolean; onOpenChange: (open: boolean) => void }) {
  const act = useBountyAction()
  const [ref, setRef] = useState('')
  const [error, setError] = useState('')
  const valid = DELIVERABLE.test(ref.trim())
  const submit = (): void => {
    setError('')
    act.mutate(
      { id: bounty.id, action: 'deliver', deliverableRef: ref.trim() },
      {
        onSuccess: () => {
          onOpenChange(false)
          setRef('')
          toast.success('交上去了')
        },
        onError: (failure) => setError(petError(failure).hint),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>交付「{bounty.title}」</DialogTitle>
          <DialogDescription>填上作品的编号，大家都能在悬赏里看到。</DialogDescription>
        </DialogHeader>
        <Input placeholder="作品编号，例如 ZING-C-000001" value={ref} onChange={(event) => setRef(event.target.value)} />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={!valid || act.isPending} onClick={submit}>{act.isPending && <Spinner />} 交付</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Delivery({ bounty, delivery, poster, open }: { bounty: Bounty; delivery: BountyDelivery; poster: boolean; open: boolean }) {
  const reject = useRejectDelivery()
  const [best, setBest] = useState(false)
  const settle = useSettleBounty()
  const rejectOne = (): void => {
    reject.mutate({ id: bounty.id, deliveryId: delivery.id }, {
      onSuccess: () => toast.success('已标不合适'),
      onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }),
    })
  }
  return (
    <div className="flex items-center gap-2 border-t px-1 py-1.5 first:border-t-0">
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-xs">{delivery.takerName ?? delivery.takerId.slice(0, 8)}</span>
          {delivery.best && <Tag tone="ok">最好</Tag>}
          {delivery.rejected && <Tag tone="muted">不合适</Tag>}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {DELIVERABLE.test(delivery.deliverableRef)
            ? <Link className="underline" to={`/pets/shop/${delivery.deliverableRef}`}>{delivery.deliverableRef}</Link>
            : delivery.deliverableRef}
          {' · '}{formatTime(delivery.deliveredAt)}
        </span>
      </span>
      {poster && open && !delivery.rejected && (
        <span className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" className="h-7 px-1.5 text-[11px]" disabled={reject.isPending} onClick={rejectOne}>不合适</Button>
          <Button size="sm" className="h-7 px-1.5 text-[11px]" onClick={() => setBest(true)}>选为最好</Button>
        </span>
      )}
      <AlertDialog open={best} onOpenChange={setBest}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>选这份为最好并结算？</AlertDialogTitle>
            <AlertDialogDescription>{bounty.credits} 点数赏金会按 80/20 分掉，结算后不能再接、再交，操作不可撤回。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>再看看</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => settle.mutate({ id: bounty.id, deliveryId: delivery.id }, {
                onSuccess: () => toast.success('已结算'),
                onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }),
              })}
            >结算</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function BountyCard({ bounty, me }: { bounty: Bounty; me: string }) {
  const [deliver, setDeliver] = useState(false)
  const [cancel, setCancel] = useState(false)
  const act = useBountyAction()
  const deadline = Date.parse(bounty.deadlineAt)
  const autoAt = Date.parse(bounty.autoSettleAt)
  const open = bounty.status === 'open'
  const now = useNow(open && (deadline > Date.now() || (bounty.deliveries.length > 0 && autoAt > Date.now())))
  const left = deadline - now
  const state = BOUNTY_STATE[bounty.status]!
  const poster = bounty.posterId === me
  const leftText = (): string => {
    if (left <= 0) return '已截止'
    const hours = left / 3_600_000
    return hours >= 48 ? `剩 ${Math.floor(hours / 24)} 天` : `剩 ${formatDuration(left)}`
  }
  const canTake = open && !poster && !bounty.mineTaken && deadline > now
  const canDeliver = open && bounty.mineTaken && !bounty.mineDelivered && deadline > now
  const autoText = (): string => autoAt <= now ? '正在自动结算…' : `还有 ${Math.max(1, Math.ceil((autoAt - now) / 86_400_000))} 天自动结算`
  const run = (action: 'take' | 'cancel'): void => {
    act.mutate(
      { id: bounty.id, action },
      {
        onSuccess: () => {
          setCancel(false)
          toast.success(action === 'take' ? '已接单，做完回这里交付' : '已取消，赏金退回')
        },
        onError: (error) => toast.error(`${petError(error).title} · ${petError(error).hint}`),
      },
    )
  }
  return (
    <article className="rounded-lg border bg-card p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag tone={state.tone}>{state.text}</Tag>
            <Mono className="text-sm font-medium">{bounty.credits} 点数</Mono>
            {poster && <Tag tone="info">我发布的</Tag>}
            {bounty.mineTaken && <Tag tone="info">我接的</Tag>}
          </div>
          <p className="mt-1 text-sm">{bounty.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {bounty.posterName ?? bounty.posterId.slice(0, 8)} 发布 ·{' '}
            <span>{bounty.takers} 人接单 · {bounty.deliveries.length} 份交付</span>
            {open && <span> · {leftText()}</span>}
          </p>
          {open && bounty.deliveries.length > 0 && deadline <= now && <p className="mt-0.5 text-xs">{autoText()}</p>}
          <p className="mt-0.5 text-[11px] text-muted-foreground">{formatRelative(bounty.createdAt)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {canTake && <Button size="sm" onClick={() => run('take')} disabled={act.isPending}>接单</Button>}
          {canDeliver && <Button size="sm" onClick={() => setDeliver(true)}>提交交付</Button>}
          {open && poster && bounty.takers === 0 && deadline > now && <Button size="sm" variant="outline" onClick={() => setCancel(true)}>取消悬赏</Button>}
        </div>
      </div>
      {bounty.deliveries.length > 0 && (
        <div className="mt-2 rounded-md border bg-background/40 px-1">
          {bounty.deliveries.map((delivery) => (
            <Delivery key={delivery.id} bounty={bounty} delivery={delivery} poster={poster} open={open} />
          ))}
        </div>
      )}
      <DeliverDialog bounty={bounty} open={deliver} onOpenChange={setDeliver} />
      <AlertDialog open={cancel} onOpenChange={setCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>取消这笔悬赏？</AlertDialogTitle>
            <AlertDialogDescription>托管的 {bounty.credits} 点数会退回你的可交易点数。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>不取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => run('cancel')}>取消悬赏</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  )
}

export function BountiesPage() {
  const me = useMe()
  const [status, setStatus] = useState('open')
  const [mine, setMine] = useState(false)
  const [publish, setPublish] = useState(false)
  const posted = useBounties(status, 'all', !mine)
  const asPoster = useBounties(status, 'poster', mine)
  const asTaker = useBounties(status, 'taker', mine)
  const seen = new Set<string>()
  const bounties = mine
    ? { ...asPoster, data: [...(asPoster.data ?? []), ...(asTaker.data ?? [])].filter((one) => !seen.has(one.id) && Boolean(seen.add(one.id))) }
    : posted

  return (
    <div className="mx-auto max-w-3xl px-4 py-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs value={status} onValueChange={setStatus}>
          <TabsList>
            <TabsTrigger value="open">开放中</TabsTrigger>
            <TabsTrigger value="settled">已结算</TabsTrigger>
            <TabsTrigger value="all">全部</TabsTrigger>
          </TabsList>
        </Tabs>
        <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} /> 只看与我相关
        </label>
        <Button size="sm" onClick={() => setPublish(true)}>+ 发布悬赏</Button>
      </div>

      {bounties.isPending && <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24" />)}</div>}
      {bounties.isError && <ErrorState error={bounties.error} onRetry={() => void bounties.refetch()} />}
      {bounties.isSuccess && bounties.data.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed py-14 text-center">
          <Scroll className="size-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">还没有悬赏</p>
          {status === 'open' && <Button onClick={() => setPublish(true)}>发布第一个悬赏</Button>}
        </div>
      )}
      <div className="space-y-2">
        {bounties.data?.map((bounty) => <BountyCard key={bounty.id} bounty={bounty} me={me.data!.id} />)}
      </div>
      <PublishDialog open={publish} onOpenChange={setPublish} />
    </div>
  )
}
