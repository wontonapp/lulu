import { CatHead } from '@/components/cat-head'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useAgent, useUpdateAgent } from '@/features/agents/data'
import { Link } from 'react-router'
import { useState } from 'react'
import { toast } from 'sonner'

import { cn } from '@/lib/utils'

import { usePets } from './data'
import { petError } from './labels'
import { Cover, Stage } from './media'

export function ChangeLookPage() {
  const pets = usePets()
  const agent = useAgent()
  const update = useUpdateAgent()
  const activeId = agent.data?.activePetId ?? null
  const [chosen, setChosen] = useState<string | null>(null)
  const petsNow = (pets.data ?? []).filter((pet) => pet.status === 'active')
  const selected = petsNow.find((pet) => pet.id === (chosen ?? activeId)) ?? petsNow[0]
  if (pets.isPending) return <div className="px-4 py-4 text-sm text-muted-foreground">正在看你的噜噜…</div>
  if (!selected) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
        <CatHead className="size-16 rounded-full" />
        <p className="text-sm text-muted-foreground">还没有噜噜</p>
        <Button asChild><Link to="/pets/shop">去扭蛋</Link></Button>
      </div>
    )
  }
  const clip = selected.clips.find((one) => one.name.startsWith('idle')) ?? selected.clips[0]
  const inUse = selected.id === activeId
  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-4">
      <div className="mx-auto w-full max-w-sm">
        <Stage clip={clip} portrait={selected.portrait} portraitFallback={selected.portraitFallback} transparent={selected.transparentPortrait} alt={selected.name} className="mx-auto aspect-square overflow-hidden rounded-2xl" />
        <p className="mt-2 text-center text-base font-medium">{selected.name}</p>
      </div>

      <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
        {petsNow.map((pet) => (
          <button
            key={pet.id}
            type="button"
            onClick={() => setChosen(pet.id)}
            className={cn('relative overflow-hidden rounded-xl border-2 bg-card text-left', pet.id === selected.id ? 'border-foreground' : 'border-transparent')}
          >
            <Cover clip={pet.clips[0]} portrait={pet.portraitSmall ?? pet.portrait} portraitFallback={pet.portraitFallback} transparent={pet.transparentPortrait} alt={pet.name} noToggle dimmed={pet.status === 'revoked'} />
            <span className="block truncate px-1.5 py-1 text-xs">{pet.name}</span>
            {pet.id === activeId && <span className="absolute top-1 right-1 rounded-full bg-foreground px-1.5 py-0.5 text-[10px] text-background">正在用</span>}
          </button>
        ))}
      </div>

      <div className="flex gap-2">
        <Button className="flex-1" size="lg" disabled={inUse || update.isPending} onClick={() => {
          update.mutate({ activePetId: selected.id }, { onSuccess: () => toast.success(`已经换成${selected.name}`), onError: (failure) => toast.error(petError(failure).title, { description: petError(failure).hint }) })
        }}>
          {update.isPending && <Spinner />} {inUse ? '正在用' : '换成它'}
        </Button>
        <Button variant="outline" size="lg" asChild><Link to="/pets/shop">去扭蛋</Link></Button>
      </div>
    </div>
  )
}
