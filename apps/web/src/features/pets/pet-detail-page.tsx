import { ChevronDown, Flask, RotateCw } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'
import { useLive } from '@/features/events/live'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'

import { ErrorDetails, ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { formatTime } from '@/lib/format'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

import { useAgent, useUpdateAgent } from '@/features/agents/data'
import { useDrinkPotion, useLedger, usePet, usePets, usePotions, useRetryState } from './data'
import { petError, LEDGER_TYPE, originOf } from './labels'
import { AssetActions } from './asset-actions'
import { clipLabel } from './clip-label'
import { Cover, Stage } from './media'
import { usePetTap } from './sound'
import type { Pet, Potion } from './types'
import { Mono, Tag } from './ui'

/** Seconds become the shortest honest wording; null means still estimating. */
function etaText(seconds: number | null): string {
  if (seconds === null) return '还在排队'
  if (seconds < 10) return '不用十秒'
  if (seconds < 60) return `大约 ${seconds} 秒`
  return `大约 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

export function DrinkProgress({ potion }: { potion: Potion }) {
  const generation = potion.generation
  const job = generation?.jobs?.[0]
  if (potion.status === 'generating') {
    return (
      <div className="w-full text-xs text-muted-foreground">
        <div className="h-1 rounded bg-muted">
          <div className="h-1 rounded bg-seal" style={{ width: `${job?.progress ?? 0}%` }} />
        </div>
        <p className="mt-1">
          {job && job.state !== 'queued' ? `拍着 · ${job.progress}% · ${etaText(job.etaSeconds)}` : '排队中'} · 好了会多一段片子
        </p>
      </div>
    )
  }
  if (potion.status === 'unused' && generation?.state === 'failed') {
    const copy = petError({ code: generation.category ?? 'generator_failed' })
    return <p className="text-[11px] text-destructive">{copy.title}。{copy.hint}</p>
  }
  return null
}

function DrinkOne({ potion, pet, onDone }: { potion: Potion; pet: Pet; onDone: () => void }) {
  const drink = useDrinkPotion()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const submit = (): void => {
    setError('')
    drink.mutate(
      { potionId: potion.id, petId: pet.id },
      {
        onSuccess: () => {
          setOpen(false)
          onDone()
          toast.success('开始拍了，生成好会多一段片子')
        },
        onError: (failure) => setError(`${petError(failure).title}：${petError(failure).hint}`),
      },
    )
  }
  return (
    <div className="rounded-xl border p-2">
      <Cover clip={potion.transform?.clips[0]} portrait={potion.transform?.portrait} alt={potion.transform?.name ?? '药水'}>
        {potion.status === 'generating' && <Tag tone="seal" className="absolute top-1.5 left-1.5 bg-background/90">拍着</Tag>}
      </Cover>
      <p className="mt-1.5 truncate text-sm font-medium">{potion.transform?.name ?? potion.transformId}</p>
      {potion.status === 'generating' ? (
        <div className="mt-1"><DrinkProgress potion={potion} /></div>
      ) : (
        <Button size="sm" className="mt-1.5 w-full" variant={potion.generation?.state === 'failed' ? 'outline' : 'default'} onClick={() => setOpen(true)}>
          <Flask /> {potion.generation?.state === 'failed' ? '再试一次' : '喝药水'}
        </Button>
      )}
      {potion.status === 'unused' && potion.generation?.state === 'failed' && <div className="mt-1"><DrinkProgress potion={potion} /></div>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>「{potion.transform?.name ?? '这瓶药水'}」给「{pet.name}」喝？</DialogTitle>
          </DialogHeader>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>再看看</Button>
            <Button className="min-w-0 shrink" disabled={drink.isPending} onClick={submit}>
              {drink.isPending && <Spinner />} <span className="min-w-0 truncate">给 {pet.name} 喝</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function PetDetailPage() {
  const { petId } = useParams()
  const pet = usePet(petId)
  const potions = usePotions(Boolean(pet.data))
  const pets = usePets(Boolean(pet.data))
  const ledger = useLedger(pet.data?.characterId)
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const retry = useRetryState()
  const agent = useAgent()
  const updateAgent = useUpdateAgent()
  const sound = usePetTap(pet.data ? [...pet.data.clips, ...pet.data.unlocked.flatMap((one) => one.clips)] : [])
  const beforeDrink = useRef<number | null>(null)
  const generating = (potions.data ?? []).some((potion) => potion.status === 'generating')
  const pendingStates = (pet.data?.clips ?? []).some((one) => one.pending === true)
  const live = useLive()
  useEffect(() => {
    if ((!generating && !pendingStates) || live) return
    const timer = window.setInterval(() => {
      void pet.refetch()
      void potions.refetch()
    }, 3_000)
    return () => window.clearInterval(timer)
  }, [generating, pendingStates, live, pet.refetch, potions.refetch])
  useEffect(() => {
    if (beforeDrink.current === null || !pet.data) return
    const fresh = pet.data.unlocked.slice(beforeDrink.current)
    beforeDrink.current = null
    const added = fresh.at(-1)?.clips
    const one = added?.[0]
    if (one) sound.play(one)
  }, [pet.data])
  // The route keeps the component between pets; a clip from the last cat must not play here.
  useEffect(() => { sound.end() }, [petId])

  if (pet.isPending) return <div className="mx-auto max-w-5xl px-4 py-4"><Skeleton className="aspect-square max-w-md" /></div>
  if (pet.isError) return <div className="px-4 py-10"><ErrorState error={pet.error} onRetry={() => void pet.refetch()} /></div>
  if (!pet.data) {
    return (
      <div className="px-4 py-10">
        <ErrorState copy={{ code: 'not_found', title: '找不到这只噜噜', hint: '可能已经不在了。', detail: undefined }} />
        <div className="mt-4 text-center">
          <Button variant="outline" asChild><Link to="/pets">回我的噜噜</Link></Button>
        </div>
      </div>
    )
  }

  const row = pet.data
  const revoked = row.status === 'revoked'
  const isActive = agent.data?.activePetId === row.id
  const use = (): void => {
    updateAgent.mutate({ activePetId: row.id }, { onSuccess: () => toast.success(`已经换成${row.name}`), onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }) })
  }
  const availablePotions = (potions.data ?? []).filter((potion) => potion.status === 'unused' || potion.status === 'generating')
  const playable = [...row.clips, ...row.unlocked.flatMap((one) => one.clips)]
  const ownClip = sound.clip && playable.some((one) => one.url === sound.clip!.url) ? sound.clip : undefined
  const stageClip = ownClip ?? row.clips[0]
  const broken = playable.filter((one) => one.failed === true)
  const signature = row.clips.find((one) => one.name.startsWith('signature'))
  const audition = (): void => {
    if (signature && signature.pending !== true && signature.failed !== true) sound.tap()
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-4">
      {!revoked && (
        <div className="mb-3 max-w-md">
          <AssetActions kind="pet" id={row.id} name={row.name} active={isActive} onUse={use} blocked={row.via === 'default' ? '初始默认噜噜不能转手' : (pets.data?.length ?? 2) <= 1 ? '最后一只噜噜不能转手' : null} />
        </div>
      )}
      <div className="mb-3 flex items-center gap-2">
        {revoked && <Tag tone="danger">已停用</Tag>}
        <Button size="sm" variant="outline" asChild disabled={revoked}>
          <Link to={`/pets/mint?basePetId=${row.id}`}>做新动作</Link>
        </Button>
      </div>

      {revoked && <p className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">这只噜噜已被停用，暂时不能使用。</p>}

      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <Stage
            clip={stageClip}
            portrait={row.portrait}
            portraitFallback={row.portraitFallback}
            transparent={row.transparentPortrait}
            alt={row.name}
            onTap={audition}
            token={sound.token}
          />
          <div className="mt-2 flex flex-wrap gap-1">
            {playable.map((one, index) => (
              <Button
                key={`${one.name}-${index}`}
                size="sm"
                variant={stageClip === one ? 'default' : 'outline'}
                className="h-7"
                disabled={one.pending === true || one.failed === true}
                onClick={() => sound.play(one)}
              >
                {clipLabel(one)}{one.pending === true ? ' · 拍着' : ''}{one.failed === true ? ' · 没拍成' : ''}
              </Button>
            ))}
          </div>
          {broken.length > 0 && (
            <div className="mt-2 space-y-1.5">
              {broken.map((one) => (
                <div key={one.name} className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-destructive">「{clipLabel(one)}」没拍成，可以重拍。</span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0"
                      disabled={retry.isPending}
                      onClick={() =>
                        retry.mutate(
                          { itemId: row.characterId, key: one.name.replace(/\.mp4$/, '') },
                          {
                            onSuccess: () => toast.success('又开始拍了，好了会多一段片子'),
                            onError: (failure) => toast.error(petError(failure).title),
                          },
                        )
                      }
                    >
                      <RotateCw /> 重拍
                    </Button>
                  </div>
                  <details className="mt-1">
                    <summary data-plain className="cursor-pointer text-muted-foreground">详情</summary>
                    <ErrorDetails detail={one.error} />
                  </details>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-5">
          {availablePotions.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-medium">喝药水，多一段动作</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {availablePotions.map((potion) => (
                  <DrinkOne
                    key={potion.id}
                    potion={potion}
                    pet={row}
                    onDone={() => {
                      beforeDrink.current = row.unlocked.length
                      void pet.refetch()
                      void potions.refetch()
                    }}
                  />
                ))}
              </div>
            </section>
          )}


          <details className="group rounded-lg border bg-card">
            <summary data-plain className="flex cursor-pointer items-center justify-between px-3 py-2 text-sm">
              详情 <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
            </summary>
            <dl className="space-y-1.5 border-t px-3 py-2 text-xs text-muted-foreground">
              <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">编号</dt><dd className="min-w-0"><Mono>{row.id}</Mono></dd></div>
              <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">来历</dt><dd className="min-w-0">{originOf(row)}</dd></div>
              <div className="flex justify-between gap-3"><dt className="shrink-0 whitespace-nowrap">到家</dt><dd className="min-w-0">{formatTime(row.createdAt)}</dd></div>
            </dl>
            <div className="flex gap-1.5 border-t p-2">
              <Button size="sm" variant="ghost" className="h-7" asChild>
                <Link to={`/pets/shop/${row.characterId}`}>作品详情</Link>
              </Button>
              <Button size="sm" variant="ghost" className="h-7" onClick={() => setLedgerOpen(true)}>出生证明</Button>
            </div>
          </details>
        </div>
      </div>

      <Sheet open={ledgerOpen} onOpenChange={setLedgerOpen}>
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader><SheetTitle>出生证明 · {row.name}</SheetTitle></SheetHeader>
          <div className="mt-2 space-y-1 overflow-y-auto px-4 pb-6 text-xs">
            {ledger.isPending && <Skeleton className="h-20" />}
            {ledger.isError && <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} compact />}
            {ledger.data?.events.filter((event) => event.pet_id === row.id || event.definition_id === row.characterId).map((event) => (
              <div key={event.seq} className="border-b py-1.5 last:border-0">#{event.seq} · {LEDGER_TYPE[event.type] ?? event.type}</div>
            ))}
            {ledger.data?.events.length === 0 && <p className="py-6 text-center text-muted-foreground">还没有记录。</p>}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
