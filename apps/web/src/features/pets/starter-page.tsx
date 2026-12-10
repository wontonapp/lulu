import { Check } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { CatHead } from '@/components/cat-head'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

import { ChangeLookPage } from './change-look-page'
import { usePickStarter, useStarter } from './data'
import { petError } from './labels'
import { Cover } from './media'
import type { Pet, StarterRole } from './types'

function Card({ role, onPicked }: { role: StarterRole; onPicked: (pet: Pet) => void }) {
  const pick = usePickStarter()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)
  const [picked, setPicked] = useState(false)
  const choose = (): void => {
    setError('')
    pick.mutate(role.id, {
      onSuccess: (body) => {
        setPicked(true)
        window.setTimeout(() => onPicked(body.pet), 800)
      },
      onError: (failure) => setError(petError(failure).title),
    })
  }
  return (
    <article className={picked ? 'relative overflow-hidden rounded-xl border-2 border-ok bg-card' : 'overflow-hidden rounded-xl border bg-card'}>
      {picked && (
        <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-1 bg-ok py-1.5 text-sm text-primary-foreground"><Check className="size-4" /> 选好了</div>
      )}
      <Cover
        clip={role.clips.find((clip) => clip.name.startsWith('idle')) ?? role.clips[0]}
        portrait={role.portrait}
        portraitFallback={role.portraitFallback}
        transparent={role.transparentPortrait}
        alt={role.name}
        className="rounded-none border-0"
        active={preview || picked}
        noToggle
        onClick={() => setPreview(true)}
      />
      <div className="space-y-2 p-3">
        <h2 className="text-base font-medium">{role.name}</h2>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <Button className="w-full" size="lg" data-track="onboarding.pick" disabled={pick.isPending || picked} onClick={choose}>
          {pick.isPending && <Spinner />} 选它
        </Button>
      </div>
    </article>
  )
}
/** Three starter cats; picking one is the only action on the screen. */
export function StarterPicker({ onPicked }: { onPicked: (pet: Pet) => void }) {
  const starter = useStarter()
  if (starter.isPending) {
    return (
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="aspect-[4/5]" />)}
      </div>
    )
  }
  if (starter.isError) return <ErrorState error={starter.error} onRetry={() => void starter.refetch()} />
  if (!starter.data.available) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-10 text-center">
        <CatHead className="size-14 rounded-full" />
        <p className="text-sm text-muted-foreground">已经选好了</p>
        <Button variant="outline" asChild>
          <a href="/pets">去看我的噜噜</a>
        </Button>
      </div>
    )
  }
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {starter.data.roles.map((role) => <Card key={role.id} role={role} onPicked={onPicked} />)}
    </div>
  )
}

export function StarterPage() {
  const navigate = useNavigate()
  const starter = useStarter()
  if (starter.data?.available === false) return <ChangeLookPage />
  return (
    <div className="mx-auto max-w-4xl px-4 py-4">
      <StarterPicker onPicked={() => navigate('/', { replace: true })} />
    </div>
  )
}

/** Full-screen first pick: no input and no tabs until there is a pet. */
export function WelcomePage() {
  const navigate = useNavigate()
  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col justify-start px-4 pt-[calc(env(safe-area-inset-top)+2.5rem)] pb-8 sm:justify-center sm:pt-8">
      <h1 className="pb-5 text-lg font-semibold">先挑一只噜噜</h1>
      <StarterPicker onPicked={() => navigate('/', { replace: true })} />
    </div>
  )
}
