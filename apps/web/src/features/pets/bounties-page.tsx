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
import { formatDuration, formatTime } from '@/lib/format'

import { useBountyAction, useBounties, useCreateBounty, useCredits } from './data'
import { BOUNTY_STATE, petError } from './labels'
import type { Bounty } from './types'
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
        <p className="text-xs text-muted-foreground">可交易额度 {balance} 点</p>
        {value > balance && <p className="text-xs text-destructive">可交易额度不足（不可交易额度不能用于悬赏）</p>}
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
  const [ref, setRef] = useState(bounty.deliverableRef ?? '')
  const [error, setError] = useState('')
  const submit = (): void => {
    setError('')
    act.mutate(
      { id: bounty.id, action: 'deliver', deliverableRef: ref.trim() },
      {
        onSuccess: () => {
          onOpenChange(false)
          toast.success('已提交，等发布者验收')
        },
        onError: (failure) => setError(petError(failure).hint),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>提交交付</DialogTitle>
          <DialogDescription>填作品编号，例如 ZING-T-000012，或写一句说明。</DialogDescription>
        </DialogHeader>
        <Input value={ref} onChange={(event) => setRef(event.target.value)} placeholder="ZING-T-000012" />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={ref.trim() === '' || act.isPending} onClick={submit}>
            {act.isPending && <Spinner />} 提交
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BountyCard({ bounty, me }: { bounty: Bounty; me: string }) {
  const act = useBountyAction()
  const [deliver, setDeliver] = useState(false)
  const [accept, setAccept] = useState(false)
  const [cancel, setCancel] = useState(false)
  const now = useNow(Date.parse(bounty.deadlineAt) > Date.now())
  const left = Date.parse(bounty.deadlineAt) - now
  const state = BOUNTY_STATE[bounty.status]!
  const leftText = (): string => {
    if (left <= 0) return '已超时'
    const hours = left / 3_600_000
    return hours >= 48 ? `${Math.floor(hours / 24)} 天` : formatDuration(left)
  }
  const run = (action: 'take' | 'accept' | 'cancel'): void => {
    act.mutate(
      { id: bounty.id, action },
      {
        onSuccess: () => {
          setAccept(false)
          setCancel(false)
          toast.success(action === 'take' ? '已接单，去「进行中」提交交付' : action === 'accept' ? '已验收并付款' : '已取消，赏金退回')
        },
        onError: (error) => toast.error(`${petError(error).title} · ${petError(error).hint}`),
      },
    )
  }
  const poster = bounty.posterId === me
  const taker = bounty.takerId === me
  return (
    <article className="rounded-lg border bg-card p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag tone={state.tone}>{state.text}</Tag>
            <Mono className="text-sm font-medium">{bounty.credits} 点</Mono>
            {poster && <Tag tone="info">我发布的</Tag>}
            {taker && <Tag tone="info">我接的</Tag>}
          </div>
          <p className="mt-1 text-sm">{bounty.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {bounty.posterName ?? bounty.posterId.slice(0, 8)} 发布
            {bounty.takerName ? ` · ${bounty.takerName} 接单` : ''}
            {['open', 'taken', 'delivered'].includes(bounty.status) ? ` · 剩 ${leftText()}` : ''}
          </p>
          {bounty.deliverableRef && (
            <p className="mt-1 text-xs">
              交付：
              {DELIVERABLE.test(bounty.deliverableRef) ? (
                <Link className="underline" to={`/pets/shop/${bounty.deliverableRef}`}>{bounty.deliverableRef}</Link>
              ) : (
                bounty.deliverableRef
              )}
            </p>
          )}
          <p className="mt-0.5 text-[11px] text-muted-foreground">{formatTime(bounty.createdAt)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {bounty.status === 'open' && !poster && (
            <Button size="sm" onClick={() => run('take')} disabled={act.isPending}>接单</Button>
          )}
          {bounty.status === 'open' && poster && (
            <>
              <span className="max-w-28 text-right text-[11px] text-muted-foreground">等别人接</span>
              <Button size="sm" variant="outline" onClick={() => setCancel(true)}>取消悬赏</Button>
            </>
          )}
          {bounty.status === 'taken' && taker && (
            <Button size="sm" onClick={() => setDeliver(true)}>提交交付</Button>
          )}
          {bounty.status === 'delivered' && poster && (
            <Button size="sm" onClick={() => setAccept(true)}>验收并付款</Button>
          )}
        </div>
      </div>

      <DeliverDialog bounty={bounty} open={deliver} onOpenChange={setDeliver} />
      <AlertDialog open={accept} onOpenChange={setAccept}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认验收并付款？</AlertDialogTitle>
            <AlertDialogDescription>托管的 {bounty.credits} 点将立刻转给接单人，操作不可撤回。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => run('accept')}>验收付款</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={cancel} onOpenChange={setCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>取消这笔悬赏？</AlertDialogTitle>
            <AlertDialogDescription>托管的 {bounty.credits} 点会退回你的可交易额度。</AlertDialogDescription>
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
            <TabsTrigger value="taken">进行中</TabsTrigger>
            <TabsTrigger value="delivered">已交付</TabsTrigger>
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
