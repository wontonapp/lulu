import { ChevronDown, ShieldCheck, ShieldQuestionMark, ShieldX } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { LuluImage } from '@/components/cat-head'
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
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useMe } from '@/features/auth/session'
import { formatTime } from '@/lib/format'

import { useBuy, useCredits, useDelist, useItem, useLedger } from './data'
import { IMAGE_CREDIT } from './credit'
import { actionClips, ItemActions } from './item-actions'
import { petError, ITEM_STATE, LEDGER_TYPE } from './labels'
import { Stage } from './media'
import { PriceDialog, TransferDialog } from './my-pets-page'
import type { Item } from './types'
import { Mono, Tag } from './ui'
import { verifyLedger, type VerifyResult } from './verify'

function BuyDialog({ item, open, onOpenChange }: { item: Item; open: boolean; onOpenChange: (open: boolean) => void }) {
  const credits = useCredits()
  const buy = useBuy()
  const [error, setError] = useState('')
  const price = item.price ?? 0
  const short = Math.max(0, price - (credits.data?.tradable ?? 0))
  const submit = (): void => {
    setError('')
    buy.mutate(
      { id: item.id, expectedPrice: price },
      {
        onSuccess: (body) => {
          onOpenChange(false)
          toast.success('买到了')
          if (body.pet) window.setTimeout(() => (window.location.href = `/pets/${body.pet!.id}`), 500)
        },
        onError: (failure) => {
          const copy = petError(failure)
          if (copy.code === 'price_changed') {
            setError('价格刚变了，刷新看看新价格再买。')
            onOpenChange(false)
            window.location.reload()
          } else setError(`${copy.title}：${copy.hint}`)
        },
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>买下「{item.manifest.name}」？</DialogTitle>
          <DialogDescription>
            花 {price} 点数，{item.kind === 'character' ? '你会得到一只噜噜。' : '你会得到一瓶药水。'}
          </DialogDescription>
        </DialogHeader>
        {short > 0 && (
          <p className="rounded-md border border-warn/40 bg-warn/5 px-2.5 py-2 text-xs text-warn">
            点数不够，还差 {short} 点数。<Link to="/pets/activities" className="underline">去做任务领点数</Link>
          </p>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>再看看</Button>
          <Button disabled={short > 0 || buy.isPending} onClick={submit}>
            {buy.isPending && <Spinner />} 买下
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function GiftDialog({ item, open, onOpenChange }: { item: Item; open: boolean; onOpenChange: (open: boolean) => void }) {
  const credits = useCredits()
  const buy = useBuy()
  const [recipient, setRecipient] = useState('')
  const [error, setError] = useState('')
  const submit = (): void => {
    setError('')
    buy.mutate(
      { id: item.id, expectedPrice: item.price ?? 0, recipient: recipient.trim() },
      {
        onSuccess: () => {
          onOpenChange(false)
          toast.success(`已经送给 ${recipient} 了`)
        },
        onError: (failure) => {
          const copy = petError(failure)
          setError(copy.code === 'not_found' ? `找不到「${recipient}」，看看名字有没有打错` : copy.hint)
        },
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>买下送给好友</DialogTitle>
          <DialogDescription>花 {item.price ?? 0} 点数，直接送到对方手里。</DialogDescription>
        </DialogHeader>
        <Input placeholder="好友的用户名" value={recipient} onChange={(event) => setRecipient(event.target.value)} />
        <p className="text-xs text-muted-foreground">你有 {credits.data?.tradable ?? 0} 点数</p>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>再看看</Button>
          <Button disabled={recipient.trim() === '' || buy.isPending} onClick={submit}>
            {buy.isPending && <Spinner />} 买下送人
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ItemPage() {
  const { itemId } = useParams()
  const item = useItem(itemId)
  const me = useMe()
  const delist = useDelist()
  const [buy, setBuy] = useState(false)
  const [gift, setGift] = useState(false)
  const [price, setPrice] = useState(false)
  const [transfer, setTransfer] = useState(false)
  const [delistOpen, setDelistOpen] = useState(false)
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [big, setBig] = useState<string | null>(null)
  const [action, setAction] = useState({ index: 0, plays: 0 })
  // The route keeps this page mounted from one work to the next.
  useEffect(() => setAction({ index: 0, plays: 0 }), [itemId])
  const ledger = useLedger(ledgerOpen ? itemId : undefined)
  const [verified, setVerified] = useState<VerifyResult | null>(null)

  if (item.isPending) return <div className="mx-auto max-w-4xl px-4 py-4"><Skeleton className="aspect-square max-w-md" /></div>
  if (item.isError) {
    return (
      <div className="px-4 py-10">
        <ErrorState error={item.error} onRetry={() => void item.refetch()} />
        <div className="mt-4 text-center">
          <Button variant="outline" asChild><Link to="/pets/shop">回商店</Link></Button>
        </div>
      </div>
    )
  }
  const row = item.data!
  const actions = actionClips(row.clips)
  const state = ITEM_STATE(row)
  const mine = me.data?.id === row.operatorId
  const official = row.creatorId === 'platform'
  const buyable = !official && row.status === 'active' && row.listed && (row.remaining ?? 0) > 0
  const note =
    row.status === 'frozen'
      ? '这件作品被冻住了，暂时不能买卖。'
      : row.status === 'retired'
        ? '这件作品已经下架，拥有的噜噜照常能玩。'
        : official && row.listed && (row.remaining ?? 0) > 0
          ? '官方作品只能在扭蛋机开到。'
          : !row.listed
            ? '这件作品不在商店里。'
            : row.remaining === 0
              ? '已经卖完了。'
              : null

  return (
    <div className="mx-auto max-w-4xl px-4 py-4">
      <div className="mb-3 flex items-center gap-2">
        <Button variant="ghost" size="sm" asChild>

        </Button>
        <h2 className="min-w-0 flex-1 truncate text-base font-medium">{row.manifest.name}</h2>
        {state.text !== '在售' && <Tag tone={state.tone}>{state.text}</Tag>}
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <Stage clip={actions[action.index] ?? actions[0]} token={action.plays} portrait={row.portrait} portraitFallback={row.portraitFallback} transparent={row.transparentPortrait} alt={row.manifest.name} />
          {row.turnaround && (
            <div className="mt-2 flex gap-2 overflow-x-auto md:overflow-visible">
              {row.portrait && (
                <button type="button" className="w-24 shrink-0 overflow-hidden rounded border md:w-1/2" onClick={() => setBig(row.portrait)}>
                  <LuluImage src={row.portraitSmall ?? row.portrait} fallback={row.portraitFallback} transparent={row.transparentPortrait} alt="定妆图" className="aspect-square w-full" />
                </button>
              )}
              <button type="button" className="w-24 shrink-0 overflow-hidden rounded border md:w-1/2" onClick={() => setBig(row.turnaround!)}>
                <LuluImage src={row.turnaroundSmall ?? row.turnaround} alt="多角度图" className="aspect-square w-full" />
              </button>
            </div>
          )}
          <ItemActions
            clips={actions}
            picked={action.index}
            onPick={(index) => setAction((now) => ({ index, plays: now.plays + 1 }))}
          />
        </div>

        <div className="space-y-3">
          <p className="text-2xl font-medium">
            <Mono>{row.price ?? '—'}</Mono> 点
          </p>

          {buyable && (
            <div className="space-y-2">
              <Button className="w-full" size="lg" onClick={() => setBuy(true)}>买下</Button>
              <Button variant="outline" className="w-full" onClick={() => setGift(true)}>买下送给好友</Button>
            </div>
          )}
          {note && <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">{note}</p>}

          <details className="group rounded-md border">
            <summary data-plain className="flex cursor-pointer items-center justify-between px-3 py-2 text-sm">
              详情 <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
            </summary>
            <dl className="space-y-1.5 border-t px-3 py-2 text-xs text-muted-foreground">
              {row.editionSize !== null && (
                <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">还剩</dt><dd className="min-w-0"><Mono>{row.remaining}</Mono> 份</dd></div>
              )}
              {row.manifest.actions.map((action) => (
                <div key={`${action.name}-${action.durationSec}`} className="flex justify-between gap-3">
                  <dt className="shrink-0 whitespace-nowrap">动作</dt>
                  <dd className="min-w-0">{action.name} <Mono>{action.durationSec} 秒</Mono></dd>
                </div>
              ))}
              <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">编号</dt><dd className="min-w-0"><Mono>{row.id}</Mono></dd></div>
              <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">上架时间</dt><dd className="min-w-0">{formatTime(row.createdAt)}</dd></div>
              {row.operatorId !== 'platform' && <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">主人</dt><dd className="min-w-0">@{row.operatorName ?? row.operatorId.slice(0, 8)}</dd></div>}
              <p className="pt-1 text-[11px]">{IMAGE_CREDIT}</p>
            </dl>
            {mine && (
              <div className="flex flex-wrap gap-1.5 border-t p-2">
                <Button size="sm" variant="outline" className="h-7" onClick={() => setPrice(true)}>
                  {row.listed ? '改价' : '上架'}
                </Button>
                {row.listed && <Button size="sm" variant="outline" className="h-7" onClick={() => setDelistOpen(true)}>下架</Button>}
                {row.status === 'active' && <Button size="sm" variant="ghost" className="h-7" onClick={() => setTransfer(true)}>转让</Button>}
              </div>
            )}
            <div className="border-t p-2">
              <Button variant="ghost" size="sm" className="h-7" onClick={() => { setVerified(null); setLedgerOpen(true) }}>
                出生证明
              </Button>
            </div>
          </details>
        </div>
      </div>

      <BuyDialog item={row} open={buy} onOpenChange={setBuy} />
      <GiftDialog item={row} open={gift} onOpenChange={setGift} />
      <PriceDialog item={row} open={price} onOpenChange={setPrice} />
      <TransferDialog item={row} open={transfer} onOpenChange={setTransfer} />

      <AlertDialog open={delistOpen} onOpenChange={setDelistOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>下架「{row.manifest.name}」？</AlertDialogTitle>
            <AlertDialogDescription>卖出的照常用，随时能再上架。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                delist.mutate(row.id, {
                  onSuccess: () => toast.success('已下架'),
                  onError: (error) => toast.error(petError(error).title),
                })
              }
            >
              下架
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={ledgerOpen} onOpenChange={setLedgerOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader><SheetTitle>出生证明 · {row.manifest.name}</SheetTitle></SheetHeader>
          <div className="mt-2 space-y-2 px-4 pb-6 text-xs">
            {ledger.isPending && <Skeleton className="h-20" />}
            {ledger.isError && <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} compact />}
            {ledger.isSuccess && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={() =>
                      void verifyLedger(ledger.data.events, ledger.data.publicKey, ledger.data.complete)
                        .then((result) => setVerified(result))
                        .catch(() => setVerified({ status: 'unavailable', reason: '验算没跑完，再试一次' }))
                    }
                  >
                    验一下
                  </Button>
                  {verified &&
                    (verified.status === 'ok' ? (
                      <Tag tone="ok"><ShieldCheck className="size-3 shrink-0" /> 是真的</Tag>
                    ) : verified.status === 'unavailable' ? (
                      <Tag tone="info" className="min-w-0 shrink leading-snug whitespace-normal"><ShieldQuestionMark className="size-3 shrink-0" /> 没法验：{verified.reason}</Tag>
                    ) : (
                      <Tag tone="danger" className="min-w-0 shrink leading-snug whitespace-normal"><ShieldX className="size-3 shrink-0" /> 对不上：{verified.reason}</Tag>
                    ))}
                </div>
                {ledger.data.events.map((event) => (
                  <div key={event.seq} className="rounded border p-2">
                    <div className="flex justify-between gap-2">
                      <span className="min-w-0">#{event.seq} · {LEDGER_TYPE[event.type] ?? event.type}</span>
                      <Mono className="shrink-0 whitespace-nowrap">{event.credits} 点数</Mono>
                    </div>
                    <p className="text-[10px] break-all font-mono text-muted-foreground">{event.hash}</p>
                  </div>
                ))}
                {ledger.data.events.length === 0 && <p className="py-6 text-center text-muted-foreground">还没有记录。</p>}
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
      {big && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 px-4 pt-[max(1rem,var(--safe-top))] pb-[max(1rem,var(--safe-bottom))]" onClick={() => setBig(null)}>
          <img src={big} alt="" className="max-h-full max-w-full rounded-lg" />
        </div>
      )}
    </div>
  )
}
