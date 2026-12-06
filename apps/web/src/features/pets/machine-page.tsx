import { useRef, useState } from 'react'
import { ArrowLeft, Flask } from '@/components/icons'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { AssetActions } from './asset-actions'
import { useCredits, useMachine, useOpenMachine, useOpens } from './data'
import { GachaCabinet, GachaStage } from './gacha'
import { petError } from './labels'
import { Cover } from './media'
import { Mono } from './ui'
import type { MachineEntry } from './data'

const TIER = {
  common: { text: '普通', className: 'bg-muted text-muted-foreground' },
  rare: { text: '稀有', className: 'bg-info/12 text-info' },
  hidden: { text: '隐藏', className: 'bg-warn/18 text-foreground' },
} as const

interface OpenBody {
  item: { manifest: { name: string }; portrait: string | null }
  tier: MachineEntry['tier']
  duplicate: boolean
  frame: boolean
  progress: { owned: number; total: number }
  pet?: { id: string; name: string }
}

export function MachinePage() {
  const { id = '' } = useParams()
  const machine = useMachine(id)
  const open = useOpenMachine(id)
  const opens = useOpens()
  const credits = useCredits()
  const [result, setResult] = useState<OpenBody | null>(null)
  const [opening, setOpening] = useState(false)
  const [nonce, setNonce] = useState(0)
  const reveal = useRef<ReturnType<typeof setTimeout> | null>(null)

  if (machine.isPending) return <div className="mx-auto max-w-4xl space-y-3 px-4 py-4"><Skeleton className="h-40" /><Skeleton className="h-64" /></div>
  if (machine.isError) return <div className="mx-auto max-w-4xl px-4 py-4"><ErrorState error={machine.error} onRetry={() => void machine.refetch()} /></div>
  const row = machine.data.machine
  const canPay = credits.data === undefined || credits.data.tradable >= row.price

  /** The capsule plays on its own clock so a fast server cannot cut the animation. */
  const draw = (): void => {
    if (open.isPending) return
    if (reveal.current) clearTimeout(reveal.current)
    setResult(null)
    setOpening(true)
    setNonce((value) => value + 1)
    open.mutate(undefined, {
      onSuccess: (body) => {
        if (body.repeat) return
        const delay = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 1_100
        reveal.current = setTimeout(() => setResult({ ...body, tier: body.tier as OpenBody['tier'] }), delay)
      },
      onError: (failure) => {
        setOpening(false)
        const copy = petError(failure)
        toast.error(copy.title, { description: copy.hint })
      },
    })
  }

  const close = (): void => {
    if (reveal.current) clearTimeout(reveal.current)
    setResult(null)
    setOpening(false)
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" asChild><Link to="/pets/shop"><ArrowLeft /> 扭蛋机</Link></Button>
        <h1 className="text-base font-semibold">{row.title}</h1>
        {row.ownedFrame && <Badge variant="outline">已集齐</Badge>}
      </div>

      <div className="mx-auto w-full max-w-md min-w-0 space-y-3">
        <GachaCabinet machine={row} full onOpen={draw} />

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="space-y-0.5 text-xs text-muted-foreground">
            {row.pity.rareIn !== null && <p>再开 <span className="font-semibold text-foreground">{row.pity.rareIn}</span> 次必出稀有</p>}
            {row.pity.hiddenIn !== null && <p>再开 <span className="font-semibold text-foreground">{row.pity.hiddenIn}</span> 次必出隐藏</p>}
          </div>
          <p className="ml-auto text-xs text-muted-foreground">余额 <Mono>{credits.data?.tradable ?? '…'}</Mono> 点</p>
        </div>
        <Button className="w-full" size="lg" data-track="gacha.draw" onClick={draw} disabled={open.isPending || !canPay || row.total === 0}>
          {open.isPending ? '扭着…' : row.total === 0 ? '还没上款' : canPay ? `扭一次 · ${row.price} 点` : '点数不足'}
        </Button>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">我的记录</h2>
        {(opens.data?.opens ?? []).filter((record) => record.machineId === id).length === 0 && <p className="text-xs text-muted-foreground">还没扭过这台。</p>}
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
          {(opens.data?.opens ?? []).filter((record) => record.machineId === id).map((record) => (
            <div key={record.id} className="space-y-0.5">
              {row.kind === 'transform'
                ? <div className="grid aspect-square place-items-center rounded-md bg-muted"><Flask className="size-5" /></div>
                : <Cover clip={undefined} portrait={record.portrait} alt={record.name} />}
              <p className={`text-[10px] ${record.duplicate ? 'text-muted-foreground' : ''}`}>{record.duplicate ? '重复' : record.name}</p>
            </div>
          ))}
        </div>
      </section>

      <Dialog open={opening} onOpenChange={(next) => !next && close()}>
        <DialogContent className="overflow-hidden bg-popover shadow-xl data-[state=open]:animate-none sm:max-w-sm" style={{ '--tone': row.color } as React.CSSProperties}>
          <DialogHeader className="text-center sm:text-center">
            <DialogTitle>{result ? (result.duplicate ? '又是这一款' : '扭到了') : '扭一下'}</DialogTitle>
            <DialogDescription aria-live="polite">
              {result ? (result.tier === 'hidden' ? '隐藏款！' : result.tier === 'rare' ? '稀有款' : '') : '扭蛋正在掉出来'}
            </DialogDescription>
          </DialogHeader>

          <GachaStage key={nonce} done={result !== null} />

          {result && (
            <div className="gacha-reveal relative mx-auto -mt-2 w-44 space-y-1.5">
              {row.kind === 'transform'
                ? <div className="grid aspect-square place-items-center rounded-2xl bg-[color-mix(in_srgb,var(--tone)_12%,var(--muted))]"><Flask className="size-16" /></div>
                : <Cover clip={undefined} portrait={result.item.portrait} alt={result.item.manifest.name} className="rounded-2xl" />}
              <p className="flex items-center justify-center gap-1.5 pt-1 text-base font-semibold">
                {result.item.manifest.name}
                <span className={`rounded px-1.5 py-0.5 text-[10px] leading-none font-normal ${TIER[result.tier].className}`}>{TIER[result.tier].text}</span>
              </p>
              {result.pet && <AssetActions kind="pet" id={result.pet.id} name={result.item.manifest.name} />}
              <p className="text-center text-xs text-muted-foreground">已有 {result.progress.owned}/{result.progress.total}</p>
              {result.frame && <p className="text-center text-xs font-medium">集齐这台了，头像框已到手</p>}
            </div>
          )}

          <DialogFooter className="gap-2 sm:flex-row [&>*]:flex-1">
            {result ? (
              <>
                <Button variant="outline" onClick={close}>收下</Button>
                <Button onClick={draw} disabled={open.isPending || !canPay}>{canPay ? `再来一次 · ${row.price} 点` : '点数不足'}</Button>
              </>
            ) : (
              <Button variant="outline" onClick={close}>先不扭了</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
