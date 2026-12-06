import { ChevronRight, Coins, Flask, Sparkles } from '@/components/icons'
import { useEffect, useState } from 'react'
import { useLive } from '@/features/events/live'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { PetPlaceholder } from '@/components/step-eyes'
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
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatTime } from '@/lib/format'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

import {
  useCancelResale,
  useCredits,
  useResale,
  useDelist,
  useDesigns,
  useDrinkPotion,
  useEntries,
  useListPrice,
  usePets,
  usePotions,
  useTransferOperator,
  useLedger,
} from './data'
import { petError, ITEM_STATE, KIND, POTION_STATE, REASON, VIA } from './labels'
import { AssetActions } from './asset-actions'
import { Cover } from './media'
import { DrinkStage } from './drink-stage'
import { DrinkProgress } from './pet-detail-page'
import type { Item, Pet, Potion } from './types'
import { Mono, PartialStrip, SectionTitle, Tag } from './ui'

function Empty({ icon, text, children }: { icon: React.ReactNode; text: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed py-12 text-center">
      <span className="text-muted-foreground">{icon}</span>
      <p className="text-sm text-muted-foreground">{text}</p>
      {children && <div className="flex gap-2">{children}</div>}
    </div>
  )
}

function CreditBar() {
  const credits = useCredits()
  const entries = useEntries(credits.isSuccess)
  const flat = entries.data?.pages.flatMap((page) => page.entries) ?? []
  const blank = credits.isPending && !navigator.onLine
  return (
    <div className={blank ? 'rounded-lg px-0 py-0' : 'rounded-lg border bg-card px-3 py-2.5'}>
      {credits.isPending && navigator.onLine && (
        <div className="flex gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-6 w-24" />
          ))}
        </div>
      )}
      {credits.isError && <PartialStrip text="额度暂时读取失败" onRetry={() => void credits.refetch()} />}
      {credits.isSuccess && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="inline-flex items-center gap-1.5">
            <Coins className="size-4 text-muted-foreground" />
            可交易 <Mono className="font-medium">{credits.data.tradable}</Mono> 点
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            不可交易 <Mono>{credits.data.bound}</Mono> 点
          </span>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="ghost" size="sm" className="ml-auto h-7 text-xs">
                明细 <ChevronRight />
              </Button>
            </SheetTrigger>
            <SheetContent className="w-full sm:max-w-md">
              <SheetHeader>
                <SheetTitle>额度流水</SheetTitle>
              </SheetHeader>
              <div className="mt-2 space-y-1 overflow-y-auto px-4 pb-6 text-sm">
                {entries.isPending && <Skeleton className="h-24" />}
                {entries.isError && <ErrorState error={entries.error} onRetry={() => void entries.refetch()} compact />}
                {entries.isSuccess && flat.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">还没有流水。</p>}
                {flat.map((entry) => (
                  <div key={entry.seq} className="flex items-baseline gap-3 border-b py-2 last:border-0">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{REASON[entry.reason] ?? entry.reason}</span>
                      <span className="block font-mono text-[11px] text-muted-foreground">{formatTime(entry.createdAt)}</span>
                    </span>
                    <Tag tone={entry.account === 'bound' ? 'info' : 'muted'}>{entry.account === 'bound' ? '不可交易' : '可交易'}</Tag>
                    <Mono className={cn('w-12 text-right', entry.amount > 0 ? 'text-ok' : 'text-foreground')}>
                      {entry.amount > 0 ? '+' : ''}
                      {entry.amount}
                    </Mono>
                  </div>
                ))}
                {entries.hasNextPage && (
                  <Button variant="outline" size="sm" className="w-full" disabled={entries.isFetchingNextPage} onClick={() => void entries.fetchNextPage()}>
                    {entries.isFetchingNextPage ? <Spinner /> : null} 加载更多
                  </Button>
                )}
              </div>
            </SheetContent>
          </Sheet>
        </div>
      )}
    </div>
  )
}

function SaleTag({ listing, name }: { listing: { id: string; price: number }; name: string }) {
  const cancel = useCancelResale()
  return (
    <span className="flex shrink-0 items-center gap-1" onClick={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <Tag tone="ok">在卖 · {listing.price} 点</Tag>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-1.5 text-[11px] text-muted-foreground"
        disabled={cancel.isPending}
        onClick={() => cancel.mutate(listing.id, {
          onSuccess: () => toast.success(`撤下来了，「${name}」回到可用`),
          onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }),
        })}
      >撤单</Button>
    </span>
  )
}

function PetCard({ pet, showActions = true, sale, blocked }: { pet: Pet; showActions?: boolean; sale?: { id: string; price: number }; blocked?: string | null }) {
  const latest = pet.unlocked.at(-1)
  const clip = latest?.clips[0] ?? pet.clips[0]
  return (
    <Link to={`/pets/${pet.id}`} className="group block rounded-lg border bg-card p-2">
      <Cover clip={clip} portrait={pet.portraitSmall ?? pet.portrait} alt={pet.name} dimmed={pet.status === 'revoked'}>
        {pet.status === 'revoked' && <Tag tone="danger" className="absolute top-1.5 left-1.5 bg-background/90">已吊销</Tag>}
      </Cover>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{pet.name}</span>
        {sale ? <SaleTag listing={sale} name={pet.name} /> : <Tag>{VIA[pet.via] ?? pet.via}</Tag>}
      </div>
      {showActions && <AssetActions kind="pet" id={pet.id} name={pet.name} blocked={blocked} />}
    </Link>
  )
}

function DrinkDialog({ potion, pets, open, onOpenChange }: { potion: Potion; pets: Pet[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const drink = useDrinkPotion()
  const [petId, setPetId] = useState('')
  const [error, setError] = useState('')
  const active = pets.filter((pet) => pet.status === 'active')
  useEffect(() => {
    if (open && petId === '' && active[0]) setPetId(active[0].id)
  }, [open, petId, active])
  const target = active.find((pet) => pet.id === petId)
  const submit = (): void => {
    setError('')
    drink.mutate(
      { potionId: potion.id, petId },
      {
        onSuccess: () => {
          onOpenChange(false)
          toast.success(`${potion.transform?.name ?? '药水'} 开始喝了，生成好会多一段片子`)
        },
        onError: (failure) => {
          const copy = petError(failure)
          setError(`${copy.title}：${copy.hint}`)
        },
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>「{potion.transform?.name ?? '这瓶药水'}」给谁喝？</DialogTitle>
        </DialogHeader>
        {active.length > 0 ? (
          <DrinkStage
            pets={active}
            petId={petId}
            onPet={setPetId}
            effectName={potion.transform?.name ?? '药水'}
            effectPortrait={potion.transform?.portrait}
            effectClip={potion.transform?.clips[0]}
          />
        ) : (
          <p className="text-sm text-muted-foreground">还没有猫，先去挑一只。</p>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={petId === '' || drink.isPending} onClick={submit}>
            {drink.isPending && <Spinner />} 给 {target?.name ?? '它'} 喝
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PotionCard({ potion, pets, sale }: { potion: Potion; pets: Pet[]; sale?: { id: string; price: number } }) {
  const [open, setOpen] = useState(false)
  const state = POTION_STATE[potion.status]!
  const clip = potion.transform?.clips[0]
  return (
    <div className="rounded-lg border bg-card p-2">
      <Cover clip={clip} portrait={potion.transform?.portraitSmall ?? potion.transform?.portrait} alt={potion.transform?.name ?? '药水'} dimmed={potion.status === 'revoked'}>
        <Tag tone={state.tone} className="absolute top-1.5 left-1.5 bg-background/90">{state.text}</Tag>
      </Cover>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{potion.transform?.name ?? potion.transformId}</span>
        {sale ? <SaleTag listing={sale} name={potion.transform?.name ?? '药水'} /> : <Tag>{VIA[potion.via] ?? potion.via}</Tag>}
      </div>
      {potion.status === 'generating' && <div className="mt-2"><DrinkProgress potion={potion} /></div>}
      {potion.status === 'unused' && (
        <Button size="sm" className="mt-2 w-full" variant={potion.generation?.state === 'failed' ? 'outline' : 'default'} onClick={() => setOpen(true)}>
          <Flask /> {potion.generation?.state === 'failed' ? '再试一次' : '喝药水'}
        </Button>
      )}
      {potion.status === 'unused' && potion.generation?.state === 'failed' && (
        <div className="mt-1"><DrinkProgress potion={potion} /></div>
      )}
      {potion.status === 'unused' && <AssetActions kind="potion" id={potion.id} name={potion.transform?.name ?? '药水'} />}
      <DrinkDialog potion={potion} pets={pets} open={open} onOpenChange={setOpen} />
    </div>
  )
}

export function PriceDialog({ item, open, onOpenChange }: { item: Item; open: boolean; onOpenChange: (open: boolean) => void }) {
  const list = useListPrice()
  const [price, setPrice] = useState(String(item.authorPrice))
  const [error, setError] = useState('')
  const amount = Number(price)
  const valid = Number.isInteger(amount) && amount >= 0
  const submit = (): void => {
    setError('')
    list.mutate(
      { id: item.id, authorPrice: amount },
      {
        onSuccess: () => {
          onOpenChange(false)
          toast.success(item.listed ? '价格已改' : '已上架')
        },
        onError: (failure) => setError(petError(failure).hint),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{item.listed ? '改价' : '上架'}</DialogTitle>
          <DialogDescription>你想多收几点？可以填 0。买家要付 {valid ? amount + item.platformFee : '—'} 点。</DialogDescription>
        </DialogHeader>
        <Input inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} aria-label="你要收几点" />
        {!valid && price !== '' && <p className="text-xs text-destructive">填 0 或正整数</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={!valid || list.isPending} onClick={submit}>
            {list.isPending && <Spinner />} {item.listed ? '保存' : '上架'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function TransferDialog({ item, open, onOpenChange }: { item: Item; open: boolean; onOpenChange: (open: boolean) => void }) {
  const transfer = useTransferOperator()
  const [to, setTo] = useState('')
  const [mode, setMode] = useState<'sale' | 'gift'>('sale')
  const [price, setPrice] = useState('1')
  const [error, setError] = useState('')
  const amount = Number(price)
  const fee = mode === 'gift' ? 1 : Math.max(1, Math.ceil(amount * 0.1) || 0)
  const submit = (): void => {
    setError('')
    transfer.mutate(
      { id: item.id, to, mode, ...(mode === 'sale' ? { price: amount } : {}) },
      {
        onSuccess: (body) => {
          onOpenChange(false)
          toast.success(`转给 ${to} 了，手续费 ${body.fee} 点`)
        },
        onError: (failure) => setError(petError(failure).hint),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>转让</DialogTitle>
          <DialogDescription>没卖完的份数跟着走，已经发出的噜噜和药水保留。</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button size="sm" variant={mode === 'sale' ? 'default' : 'outline'} onClick={() => setMode('sale')}>出售</Button>
          <Button size="sm" variant={mode === 'gift' ? 'default' : 'outline'} onClick={() => setMode('gift')}>赠送</Button>
        </div>
        <Input placeholder="对方的用户名" value={to} onChange={(event) => setTo(event.target.value)} />
        {mode === 'sale' && <Input inputMode="numeric" placeholder="成交价" value={price} onChange={(event) => setPrice(event.target.value)} />}
        <p className="text-xs text-muted-foreground">
          {mode === 'sale' ? `买方另付 ${fee} 点` : '由你支付 1 点'}
        </p>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={to.trim() === '' || transfer.isPending || (mode === 'sale' && !Number.isInteger(amount))} onClick={submit}>
            {transfer.isPending && <Spinner />} 确认转让
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DesignCard({ item }: { item: Item }) {
  const [price, setPrice] = useState(false)
  const [transfer, setTransfer] = useState(false)
  const [delist, setDelist] = useState(false)
  const [ledger, setLedger] = useState(false)
  const del = useDelist()
  const events = useLedger(ledger ? item.id : undefined)
  const state = ITEM_STATE(item)
  const canList = item.remaining !== 0 && item.status !== 'frozen' && item.operatorId !== 'platform'
  return (
    <div className="flex gap-3 rounded-lg border bg-card p-2.5">
      <Link to={`/pets/shop/${item.id}`} className="w-20 shrink-0">
        <Cover clip={item.clips[0]} portrait={item.portraitSmall ?? item.portrait} alt={item.manifest.name} />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <Mono className="text-[11px] text-muted-foreground">{item.id}</Mono>
          <Tag>{KIND[item.kind]}</Tag>
          <Tag tone={state.tone}>{state.text}</Tag>
        </div>
        <Link to={`/pets/shop/${item.id}`} className="mt-0.5 block truncate text-sm font-medium hover:underline">
          {item.manifest.name}
        </Link>
        <p className="text-xs text-muted-foreground">
          已发 {item.issued}/{item.editionSize ?? '不限'} · 剩 {item.remaining ?? '不限'} · {item.price === null ? '未定价' : `${item.price} 点`} · 抽成 {item.platformFee} 点
        </p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {canList && (
            <Button size="sm" variant="outline" className="h-7" onClick={() => setPrice(true)}>
              {item.listed ? '改价' : '上架'}
            </Button>
          )}
          {item.listed && (
            <Button size="sm" variant="outline" className="h-7" onClick={() => setDelist(true)}>下架</Button>
          )}
          {item.operatorId !== 'platform' && item.status !== 'frozen' && (
            <Button size="sm" variant="ghost" className="h-7" onClick={() => setTransfer(true)}>转让</Button>
          )}
          <Button size="sm" variant="ghost" className="h-7" onClick={() => setLedger(true)}>溯源记录</Button>
        </div>
      </div>
      <PriceDialog item={item} open={price} onOpenChange={setPrice} />
      <TransferDialog item={item} open={transfer} onOpenChange={setTransfer} />
      <AlertDialog open={delist} onOpenChange={setDelist}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>下架「{item.manifest.name}」？</AlertDialogTitle>
            <AlertDialogDescription>已卖出的噜噜和药水照常用，随时可以再上架。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                del.mutate(item.id, {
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
      <Sheet open={ledger} onOpenChange={setLedger}>
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>溯源记录 · {item.id}</SheetTitle>
          </SheetHeader>
          <div className="mt-2 space-y-1 overflow-y-auto px-4 pb-6 text-xs">
            {events.isPending && <Skeleton className="h-20" />}
            {events.isError && <ErrorState error={events.error} onRetry={() => void events.refetch()} compact />}
            {events.data?.events.map((event) => (
              <div key={event.seq} className="border-b py-1.5 last:border-0">
                <div className="flex justify-between">
                  <span>#{event.seq} · {event.type}</span>
                  <Mono>{event.credits} 点</Mono>
                </div>
                <p className="font-mono text-[10px] break-all text-muted-foreground">{event.hash.slice(0, 24)}…</p>
              </div>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

export function MyPetsPage() {
  const pets = usePets()
  const potions = usePotions()
  const designs = useDesigns()
  const resale = useResale()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') ?? 'pets'
  const live = useLive()
  const generating = (potions.data ?? []).some((potion) => potion.status === 'generating')
  useEffect(() => {
    if (!generating || live) return
    const timer = window.setInterval(() => {
      void pets.refetch()
      void potions.refetch()
    }, 3_000)
    return () => window.clearInterval(timer)
  }, [generating, live, pets.refetch, potions.refetch])

  const saleOf = (id: string): { id: string; price: number } | undefined => {
    const listing = resale.data?.listings.find((one) => one.asset.id === id)
    return listing ? { id: listing.id, price: listing.price } : undefined
  }
  const petsCount = pets.data?.length ?? 0
  const blockedFor = (pet: Pet): string | null =>
    pet.status === 'revoked' ? '已吊销' : (pet.via as string) === 'default' ? '小花、小白、小灰不能转手' : petsCount <= 1 ? '最后一只噜噜不能转手' : null

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-4">
      <CreditBar />
      <Tabs value={tab} onValueChange={(value) => setParams(value === 'pets' ? {} : { tab: value }, { replace: true })}>
        <div className="flex items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="pets">噜噜 {pets.data ? `(${pets.data.length})` : ''}</TabsTrigger>
            <TabsTrigger value="potions">药水 {potions.data ? `(${potions.data.length})` : ''}</TabsTrigger>
            <TabsTrigger value="designs">我的设计 {designs.data ? `(${designs.data.length})` : ''}</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="pets" className="mt-3">
          {pets.isPending && navigator.onLine && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-[4/5]" />)}</div>}
          {pets.isError && <ErrorState error={pets.error} onRetry={() => void pets.refetch()} />}
          {pets.isSuccess && pets.data.length === 0 && (
            <Empty icon={<PetPlaceholder className="size-14" />} text="还没有猫">
              <Button asChild><Link to="/pets/starter">挑一只猫</Link></Button>
              <Button variant="outline" asChild><Link to="/pets/shop">逛逛商店</Link></Button>
            </Empty>
          )}
          {pets.isSuccess && pets.data.length > 0 && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {pets.data.map((pet) => <PetCard key={pet.id} pet={pet} sale={saleOf(pet.id)} blocked={blockedFor(pet)} />)}
            </div>
          )}
        </TabsContent>

        <TabsContent value="potions" className="mt-3">
          {potions.isPending && navigator.onLine && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-48" />)}</div>}
          {potions.isError && <ErrorState error={potions.error} onRetry={() => void potions.refetch()} />}
          {potions.isSuccess && potions.data.length === 0 && (
            <Empty icon={<Flask className="size-8" />} text="还没有药水">
              <Button variant="outline" asChild><Link to="/pets/shop">逛逛商店</Link></Button>
            </Empty>
          )}
          {potions.isSuccess && potions.data.length > 0 && (
            <>
              <SectionTitle>未使用</SectionTitle>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {potions.data.filter((potion) => potion.status === 'unused').map((potion) => (
                  <PotionCard key={potion.id} potion={potion} pets={pets.data ?? []} sale={saleOf(potion.id)} />
                ))}
              </div>
              {potions.data.some((potion) => potion.status !== 'unused') && (
                <div className="mt-5">
                  <SectionTitle>已使用 / 已失效</SectionTitle>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {potions.data.filter((potion) => potion.status !== 'unused').map((potion) => (
                      <PotionCard key={potion.id} potion={potion} pets={pets.data ?? []} sale={saleOf(potion.id)} />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </TabsContent>

        <TabsContent value="designs" className="mt-3">
          {designs.isPending && navigator.onLine && <Skeleton className="h-40" />}
          {designs.isError && <ErrorState error={designs.error} onRetry={() => void designs.refetch()} />}
          {designs.isSuccess && designs.data.length === 0 && (
            <Empty icon={<Sparkles className="size-8" />} text="还没有经营中的设计">
              <Button asChild><Link to="/pets/mint">去设计</Link></Button>
            </Empty>
          )}
          {designs.isSuccess && designs.data.length > 0 && (
            <div className="space-y-2">
              {designs.data.map((item) => <DesignCard key={item.id} item={item} />)}
            </div>
          )}
        </TabsContent>
      </Tabs>
      {pets.data?.length === 0 && potions.data?.length === 0 && (
        <p className="text-center text-xs text-muted-foreground">先挑一只噜噜。</p>
      )}
    </div>
  )
}
