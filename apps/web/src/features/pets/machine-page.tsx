import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { useMotionTurnedOff } from '@/lib/motion'
import { AssetActions } from './asset-actions'
import { StarPull, type StarPullHandle, type StarPrize, type Rarity } from './capsule/starpull'
import { canRenderCapsule, resetCapsuleSupport } from './capsule/support'
import { useCredits, useMachine, useOpenMachine, useOpens } from './data'
import { GachaCabinet, GachaReel, GachaStage, PotionArt } from './gacha'
import { petError } from './labels'
import { Cover } from './media'
import { Mono } from './ui'
import type { MachineEntry } from './data'

const TIER = {
  common: { text: '普通', className: 'bg-muted text-muted-foreground' },
  rare: { text: '稀有', className: 'bg-info/12 text-info' },
  hidden: { text: '隐藏', className: 'bg-warn/18 text-foreground' },
} as const

/** Rarity only picks the shell colours. */
const RARITY: Record<MachineEntry['tier'], Rarity> = { common: 'common', rare: 'rare', hidden: 'hidden' }

interface OpenBody {
  item: { manifest: { name: string }; portrait: string | null }
  tier: MachineEntry['tier']
  duplicate: boolean
  frame: boolean
  progress: { owned: number; total: number }
  pet?: { id: string; name: string }
}

/** Keyed by machine so a jump to another machine starts with no result, error or timer from the last one. */
export function MachinePage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  return <Machine key={id} id={id} navigate={navigate} />
}

function Machine({ id, navigate }: { id: string; navigate: ReturnType<typeof useNavigate> }) {
  const machine = useMachine(id)
  const open = useOpenMachine(id)
  const calm = useMotionTurnedOff()
  const opens = useOpens()
  const credits = useCredits()
  const [result, setResult] = useState<OpenBody | null>(null)
  const [opening, setOpening] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [solid, setSolid] = useState(canRenderCapsule)
  const [flat, setFlat] = useState(!solid)
  const [playing, setPlaying] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [action, setAction] = useState<null | 'send' | 'trade' | 'sell'>(null)
  const capsule = useRef<StarPullHandle>(null)
  const reveal = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (reveal.current) clearTimeout(reveal.current) }, [])

  if (machine.isPending) return <div className="mx-auto max-w-4xl space-y-3 px-4 py-4"><Skeleton className="h-40" /><Skeleton className="h-64" /></div>
  if (machine.isError) return <div className="mx-auto max-w-4xl px-4 py-4"><ErrorState error={machine.error} onRetry={() => void machine.refetch()} /></div>
  const row = machine.data.machine
  const useSolid = solid && !calm && row.kind !== 'transform'
  const canPay = credits.data === undefined || credits.data.total >= row.price

  const busy = open.isPending || playing || (opening && result === null)

  /**
   * Nothing moves until the server has answered: the capsule's colours come
   * from the result, and a failed draw must not look like a capsule on its way.
   * The flat page has no such tie and shows its stand-in drop while waiting.
   */
  const draw = (): void => {
    if (busy || !canPay || row.total === 0) return
    if (reveal.current) clearTimeout(reveal.current)
    setResult(null)
    setFailure(null)
    capsule.current?.reset()
    if (!useSolid) {
      setOpening(true)
      setNonce((value) => value + 1)
    }
    open.mutate(undefined, {
      onSuccess: (body) => {
        if (body.repeat) { setOpening(false); setPlaying(false); return }
        const next = { ...body, tier: body.tier as OpenBody['tier'] }
        if (!useSolid) {
          // With motion off there is no drop to wait for.
          if (calm) setResult(next)
          else reveal.current = setTimeout(() => setResult(next), 1_100)
          return
        }
        setResult(next)
        setPlaying(true)
        const prize: StarPrize = {
          name: next.item.manifest.name,
          line: next.duplicate ? '又扭到这一只了。' : next.tier === 'hidden' ? '隐藏款，运气很好。' : next.tier === 'rare' ? '稀有的那一只。' : '这是今天的普通款。',
          portrait: row.kind === 'transform' ? null : next.item.portrait,
          rarity: RARITY[next.tier],
          duplicate: next.duplicate,
          owned: next.progress.owned,
          total: next.progress.total,
          pet: Boolean(next.pet),
        }
        capsule.current?.play({ ...prize, price: row.price, stars: prize.rarity === 'hidden' ? 3 : prize.rarity === 'rare' ? 2 : 1 })
      },
      onError: (error) => {
        setOpening(false)
        setPlaying(false)
        setFailure(error)
      },
    })
  }

  const close = (): void => {
    if (reveal.current) clearTimeout(reveal.current)
    setResult(null)
    setOpening(false)
    setPlaying(false)
    setAction(null)
    capsule.current?.reset()
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-4">
      <div className="flex items-center gap-2">
        {row.ownedFrame && <Badge variant="outline">已集齐</Badge>}
      </div>

      <div className="mx-auto w-full max-w-md min-w-0 space-y-3">
        {useSolid
          ? <StarPull ref={capsule} onDraw={draw} onKeep={() => { if (result?.pet) void navigate(`/pets/${result.pet.id}`); else close() }} onAction={setAction} onUnavailable={() => { setSolid(false); setFlat(true); setPlaying(false); setAction(null) }} onDone={() => setPlaying(false)} owned={row.entries.filter((entry) => entry.owned).length} total={row.total} price={row.price} canPay={canPay} active={result !== null} />
          : <GachaCabinet machine={row} full onOpen={draw} />}

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="space-y-0.5 text-xs text-muted-foreground">
            {row.pity.rareIn !== null && <p>再开 <span className="font-semibold text-foreground">{row.pity.rareIn}</span> 次必出稀有</p>}
            {row.pity.hiddenIn !== null && <p>再开 <span className="font-semibold text-foreground">{row.pity.hiddenIn}</span> 次必出隐藏</p>}
          </div>
          <p className="ml-auto text-xs text-muted-foreground">点数 <Mono>{credits.data?.total ?? '…'}</Mono></p>
        </div>
        <Button className="w-full" size="lg" data-track="gacha.draw" onClick={draw} disabled={busy || !canPay || row.total === 0}>
          {busy ? '扭着…' : row.total === 0 ? '还没上款' : canPay ? `扭一次 · ${row.price} 点数` : '点数不足'}
        </Button>
        {row.kind !== 'transform' && !useSolid && flat && <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground">扭蛋机画面没打开，先用静态版，抽奖结果照常。<button type="button" className="underline" onClick={() => { resetCapsuleSupport(); const ok = canRenderCapsule(); setSolid(ok); setFlat(!ok) }}>再试</button></p>}
        {failure !== null && <ErrorState compact error={failure} copy={petError(failure)} onRetry={draw} />}
        {useSolid && <GachaReel machine={row} hideProgress />}
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">我的记录</h2>
        {(opens.data?.opens ?? []).filter((record) => record.machineId === id).length === 0 && <p className="text-xs text-muted-foreground">还没扭过这台。</p>}
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
          {(opens.data?.opens ?? []).filter((record) => record.machineId === id).map((record) => (
            <div key={record.id} className="space-y-0.5">
              {row.kind === 'transform'
                ? <div className="aspect-square rounded-md bg-muted p-0.5"><PotionArt name={record.name} /></div>
                : <Cover clip={undefined} portrait={record.portrait} alt={record.name} />}
              <p className={`text-[10px] ${record.duplicate ? 'text-muted-foreground' : ''}`}>{record.duplicate ? '重复' : record.name}</p>
            </div>
          ))}
        </div>
      </section>

      <Dialog open={(opening || result !== null) && !useSolid} onOpenChange={(next) => !next && close()}>
        <DialogContent className="overflow-x-hidden bg-popover shadow-xl data-[state=open]:animate-none sm:max-w-sm" style={{ '--tone': row.color } as React.CSSProperties}>
          <DialogHeader className="text-center sm:text-center sm:[--dialog-title-pl:0.75rem]">
            <DialogTitle>{result ? (result.duplicate ? '又是这一款' : '扭到了') : '扭一下'}</DialogTitle>
            <DialogDescription aria-live="polite">
              {result ? (result.tier === 'hidden' ? '隐藏款！' : result.tier === 'rare' ? '稀有款' : '') : '扭蛋正在掉出来'}
            </DialogDescription>
          </DialogHeader>

          {!useSolid && <GachaStage key={nonce} done={result !== null} />}

          {result && (
            <div className="gacha-reveal relative mx-auto -mt-2 w-44 space-y-1.5">
              {row.kind === 'transform'
                ? <div className="aspect-square rounded-2xl bg-[color-mix(in_srgb,var(--tone)_12%,var(--muted))] p-2"><PotionArt name={result.item.manifest.name} /></div>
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
                {result.pet
                  ? <Button asChild><Link to={`/pets/${result.pet.id}`} onClick={close}>收下</Link></Button>
                  : <Button onClick={close}>收下</Button>}
                <Button variant="outline" onClick={draw} disabled={busy || !canPay}>{canPay ? `再来一次 · ${row.price} 点数` : '点数不足'}</Button>
              </>
            ) : (
              <Button variant="outline" onClick={close}>先不扭了</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {useSolid && result?.pet && action && <AssetActions kind="pet" id={result.pet.id} name={result.item.manifest.name} initial={action === 'send' ? 'gift' : action} onClose={() => setAction(null)} hideTriggers />}
    </div>
  )
}
