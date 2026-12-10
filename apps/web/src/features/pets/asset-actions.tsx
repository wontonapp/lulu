import { useDeferredValue, useEffect, useState } from 'react'
import { ArrowLeftRight, Gift, Paw, Tag } from '@/components/icons'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { useGift, useOfferTrade, useSell, useUserAssets } from './data'
import { FriendPicker } from './friend-picker'
import { petError } from './labels'
import { Cover } from './media'

export function AssetActions({ kind, id, name, blocked, active, onUse, initial, onClose, hideTriggers }: { kind: 'pet' | 'potion'; id: string; name: string; blocked?: string | null; active?: boolean; onUse?: () => void; initial?: 'gift' | 'sell' | 'trade' | null; onClose?: () => void; hideTriggers?: boolean }) {
  const gift = useGift()
  const sell = useSell()
  const trade = useOfferTrade()
  const [mode, setMode] = useState<'gift' | 'sell' | 'trade' | null>(initial ?? null)
  useEffect(() => { if (initial) setMode(initial) }, [initial])
  const [to, setTo] = useState('')
  const [price, setPrice] = useState('10')
  const [error, setError] = useState('')
  const [want, setWant] = useState('')
  const deferredTo = useDeferredValue(to)
  const assets = useUserAssets(mode === 'trade' ? deferredTo : '')
  const options = [
    ...(assets.data?.pets ?? []).map((asset) => ({ kind: 'pet' as const, id: asset.id, name: asset.name, portrait: asset.portrait, transferable: asset.transferable, reason: asset.reason })),
    ...(assets.data?.potions ?? []).map((asset) => ({ kind: 'potion' as const, id: asset.id, name: asset.transform?.name ?? '药水', portrait: asset.transform?.portrait ?? null, transferable: asset.transferable, reason: asset.reason })),
  ]

  const close = (): void => { setMode(null); setError(''); setWant(''); onClose?.() }

  const sendGift = (): void => {
    setError('')
    gift.mutate({ kind, id, to: to.trim() }, {
      onSuccess: () => { toast.success('送出去了'); close() },
      onError: (failure) => {
        const copy = petError(failure); setError(`${copy.title}：${copy.hint}`)
      },
    })
  }

  return (
    <div className="mt-1.5" onClick={(event) => { event.preventDefault(); event.stopPropagation() }}>
      {kind === 'pet' && onUse && (
        <Button size="sm" variant="ghost" className="mb-1 h-7 w-full justify-start gap-1 px-1 text-xs text-muted-foreground" disabled={active} onClick={onUse}><Paw /> {active ? '正在用' : '用它'}</Button>
      )}
      {!hideTriggers && <div className="grid grid-cols-3">
        <Button size="sm" variant="ghost" className="h-9 min-w-0 gap-1 px-0 text-xs text-muted-foreground sm:h-7" disabled={Boolean(blocked) || active} onClick={() => setMode('gift')}><Gift /> 送</Button>
        <Button size="sm" variant="ghost" className="h-9 min-w-0 gap-1 px-0 text-xs text-muted-foreground sm:h-7" disabled={Boolean(blocked) || active} onClick={() => setMode('trade')}><ArrowLeftRight /> 交换</Button>
        <Button size="sm" variant="ghost" className="h-9 min-w-0 gap-1 px-0 text-xs text-muted-foreground sm:h-7" disabled={Boolean(blocked) || active} onClick={() => setMode('sell')}><Tag /> 卖</Button>
      </div>}
      {active && <p className="mt-0.5 text-[11px] text-muted-foreground">正在用的形象，先换一只再送、交换或卖</p>}
      {!active && blocked && <p className="mt-0.5 text-[11px] text-muted-foreground">{blocked}</p>}

      <Dialog open={mode === 'gift'} onOpenChange={(next) => !next && close()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>把「{name}」送人</DialogTitle><DialogDescription>从好友里挑，或直接填用户名，送到名下，对方会收到通知。</DialogDescription></DialogHeader>
          <div className="space-y-1.5"><Label htmlFor="gift-to">送给谁</Label><FriendPicker id="gift-to" value={to} onChange={setTo} /></div>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={close}>取消</Button>
            <Button onClick={() => sendGift()} disabled={gift.isPending || to.trim() === ''}>送</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={mode === 'sell'} onOpenChange={(next) => !next && close()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>卖「{name}」</DialogTitle><DialogDescription>标点数挂到商店“别人在卖”，不收手续费。买家付多少你收多少。</DialogDescription></DialogHeader>
          <div className="space-y-1.5"><Label htmlFor="sell-price">价格（点）</Label><Input id="sell-price" inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} /></div>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={close}>取消</Button>
            <Button
              disabled={sell.isPending}
              onClick={() => sell.mutate({ kind, id, price: Number(price) }, {
                onSuccess: () => { toast.success(`挂出去了，${price} 点数`); close() },
                onError: (failure) => { const copy = petError(failure); setError(`${copy.title}：${copy.hint}`) },
              })}
            >挂出</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={mode === 'trade'} onOpenChange={(next) => !next && close()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>用「{name}」交换</DialogTitle></DialogHeader>
          <FriendPicker value={to} onChange={(next) => { setTo(next); setWant('') }} />
          {assets.isPending && to.trim() !== '' && <p className="text-xs text-muted-foreground">正在看对方的东西…</p>}
          {assets.isError && <p className="text-xs text-destructive">{petError(assets.error).title}：{petError(assets.error).hint}</p>}
          {assets.isSuccess && (
            <div className="max-h-56 space-y-1 overflow-y-auto">
              <p className="text-xs text-muted-foreground">{assets.data.user.displayName} 的东西</p>
              {options.every((asset) => !asset.transferable) && <p className="text-xs text-muted-foreground">对方现在没有能换的东西。</p>}
              {options.map((asset) => {
                const selected = want === `${asset.kind}:${asset.id}`
                return (
                  <label key={`${asset.kind}:${asset.id}`} onClick={(event) => event.stopPropagation()} className={cn('flex items-center gap-2 rounded border p-1.5 text-xs', asset.transferable && 'cursor-pointer', !asset.transferable && 'opacity-55', selected && 'border-foreground bg-muted')}>
                    <input
                      type="radio"
                      name="want"
                      className="sr-only"
                      disabled={!asset.transferable}
                      checked={selected}
                      onChange={() => setWant(`${asset.kind}:${asset.id}`)}
                    />
                    <span aria-hidden className={cn('flex size-3.5 shrink-0 items-center justify-center rounded-full border', selected && 'border-foreground')}>
                      {selected && <span className="size-1.5 rounded-full bg-foreground" />}
                    </span>
                    <Cover clip={undefined} portrait={asset.portrait} alt={asset.name} className="w-9 shrink-0 rounded" noToggle />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{asset.name}</span>
                      {!asset.transferable && <span className="block text-[11px] text-muted-foreground">{asset.reason}</span>}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={close}>取消</Button>
            <Button
              disabled={trade.isPending || want === ''}
              onClick={() => {
                const [wantKind, wantId] = want.split(':') as ['pet' | 'potion', string]
                trade.mutate({ giveKind: kind, giveId: id, wantKind, wantId, to: to.trim() }, {
                  onSuccess: () => { toast.success('交换请求已发出'); close() },
                  onError: (failure) => { const copy = petError(failure); setError(`${copy.title}：${copy.hint}`) },
                })
              }}
            >发起交换</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
