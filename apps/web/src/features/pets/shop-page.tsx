import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

import { useBuyResale, useCancelResale, useMachines, useResale, useShop } from './data'
import type { Machine } from './data'
import { GachaCabinet } from './gacha'
import { petError } from './labels'
import { Cover } from './media'
import type { Item, Kind } from './types'
import { Mono, Tag } from './ui'

function Card({ item }: { item: Item }) {
  return (
    <Link to={`/pets/shop/${item.id}`} className="block">
      <Cover clip={item.clips[0] ?? undefined} portrait={item.portraitSmall ?? item.portrait} portraitFallback={item.portraitFallback} transparent={item.transparentPortrait} alt={item.manifest.name} />
      <p className="mt-1.5 truncate text-sm font-medium">{item.manifest.name}</p>
      <Mono className="text-sm text-muted-foreground">{item.price} 点数</Mono>
    </Link>
  )
}

function MachineCard({ machine }: { machine: Machine }) {
  return (
    <Link to={`/pets/machines/${machine.id}`} className="block min-w-0 space-y-1.5">
      <p className="px-0.5 text-sm font-medium">{machine.title}</p>
      <GachaCabinet machine={machine} />
    </Link>
  )
}

export function ShopPage() {
  const [kind, setKind] = useState<Kind>('character')
  const shop = useShop(kind)
  const machines = useMachines()
  const resale = useResale()
  const buy = useBuyResale()
  const cancel = useCancelResale()
  const navigate = useNavigate()

  const all = machines.data?.machines ?? []
  const featured = all.filter((machine) => machine.category !== 'theme')
  const themes = all.filter((machine) => machine.category === 'theme')

  return (
    <div className="mx-auto max-w-6xl space-y-7 px-4 py-4 pb-24 md:pb-8">
      <section className="space-y-2">
        <h1 className="text-base font-semibold">扭蛋机</h1>
        {machines.isPending && <div className="grid gap-3 sm:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-56" />)}</div>}
        {machines.isError && <ErrorState error={machines.error} onRetry={() => void machines.refetch()} compact />}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 [&>*]:min-w-0">
          {featured.map((machine) => <MachineCard key={machine.id} machine={machine} />)}
        </div>
        {themes.length > 0 && (
          <>
            <h2 className="pt-2 text-sm font-medium">主题</h2>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3 [&>*]:min-w-0">
              {themes.map((machine) => <MachineCard key={machine.id} machine={machine} />)}
            </div>
          </>
        )}
      </section>

      <section className="space-y-2">
        <h1 className="text-base font-semibold">别人在卖</h1>
        {resale.isSuccess && resale.data.listings.length === 0 && <p className="rounded-lg border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">还没有人挂单。</p>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
          {(resale.data?.listings ?? []).map((row) => {
            const name = row.asset.name ?? row.asset.transform?.name ?? '东西'
            const portrait = row.asset.portrait ?? row.asset.transform?.portrait ?? null
            return (
              <div key={row.id} className="overflow-hidden rounded-xl border bg-card">
                <Cover clip={undefined} portrait={portrait} alt={name} className="rounded-none after:rounded-none" />
                <div className="space-y-0.5 p-2.5">
                  <p className="truncate text-sm font-medium">{name}</p>
                  <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    {row.mine ? <Tag tone="ok">我的</Tag> : null}
                    <span className="min-w-0 truncate">{row.mine ? '在卖' : `${row.seller} 卖`}</span>
                  </p>
                  <div className="flex items-center justify-between gap-2 pt-1.5">
                    <Mono className="text-sm">{row.price} 点数</Mono>
                    {row.mine ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={cancel.isPending}
                        onClick={() => cancel.mutate(row.id, {
                          onSuccess: () => toast.success(`撤下来了，「${name}」回到可用`),
                          onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }),
                        })}
                      >撤单</Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={buy.isPending}
                        onClick={() => buy.mutate(row.id, {
                          onSuccess: (body) => toast.success(`买到了「${body.name}」`, {
                            action: { label: '去看看', onClick: () => navigate(body.kind === 'potion' ? '/pets?tab=potions' : '/pets') },
                          }),
                          onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }),
                        })}
                      >买下</Button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      <section className="space-y-2">
        <h1 className="text-base font-semibold">别人的设计</h1>
        <ToggleGroup type="single" value={kind} onValueChange={(value) => value && setKind(value as Kind)} size="sm">
          <ToggleGroupItem value="character">角色</ToggleGroupItem>
          <ToggleGroupItem value="transform">药水</ToggleGroupItem>
        </ToggleGroup>
        {shop.isPending && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-[4/5]" />)}</div>}
        {shop.isError && <ErrorState error={shop.error} onRetry={() => void shop.refetch()} />}
        {shop.isSuccess && shop.data.length === 0 && <p className="rounded-lg border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">{kind === 'character' ? '还没有角色上架。' : '还没有药水上架。'}</p>}
        {shop.isSuccess && shop.data.length > 0 && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-4">
            {shop.data.map((item) => <Card key={item.id} item={item} />)}
          </div>
        )}
      </section>
    </div>
  )
}
