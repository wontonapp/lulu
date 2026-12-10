import { CalendarCheck, CalendarOff, Check, Gift } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { ClipLayer, StillImage } from '@/components/cat-head/clip'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { formatTime } from '@/lib/format'

import { activitiesKey, useActivities, useClaim, useDrinkPotion, usePets, usePotions } from './data'
import { DrinkStage } from './drink-stage'
import { petError, rewardText } from './labels'
import type { Activity, Potion, Reward } from './types'

const ORDER = ['checkin', 'daily_task', 'campaign', 'invite']

interface Claimed extends Reward {
  delivered: boolean
}

function ActivityCard({ activity, onClaimed }: { activity: Activity; onClaimed: (rewards: Claimed[]) => void }) {

  const claim = useClaim()
  const started = Date.parse(activity.startsAt) <= Date.now()
  const preview = activity.rewards.find((reward) => reward.preview)?.preview
  const submit = (): void => {
    claim.mutate(activity.id, {
      onSuccess: (body) => {
        toast.success(`领到了：${activity.rewards.map(rewardText).join('、')}`, { position: 'bottom-center' })
        onClaimed(body.rewards as Claimed[])
      },
      onError: (error) => toast.error(`${petError(error).title} · ${petError(error).hint}`),
    })
  }
  return (
    <article className="overflow-hidden rounded-xl border bg-card">
      {preview && (
        <div className="relative aspect-[3/2] overflow-hidden bg-muted">
          <StillImage className="size-full" sources={[preview.clip?.poster, preview.portrait]} alt="" />
          {preview.clip && <ClipLayer src={preview.clip.url} label="" loop autoPlay />}
        </div>
      )}
      <div className="space-y-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-base font-medium">{activity.title}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{activity.rewards.map(rewardText).join('、')}</p>
            {activity.endsAt && <p className="mt-0.5 text-xs text-muted-foreground">{formatTime(activity.endsAt)} 截止</p>}
          </div>
          <span className="mt-0.5 shrink-0 text-muted-foreground">
            {activity.kind === 'checkin' ? <CalendarCheck className="size-5" /> : <Gift className="size-5" />}
          </span>
        </div>
        <div className="flex min-h-9 items-center">
          {activity.claimed ? (
            <Button className="w-full" variant="secondary" disabled><Check /> 领过了</Button>
          ) : activity.eligible && started ? (
            <Button className="w-full" disabled={claim.isPending} onClick={submit}>
              {claim.isPending && <Spinner />} {activity.kind === 'checkin' ? '签到' : '领取'}
            </Button>
          ) : started && activity.condition !== 'message_today' ? (
            <p className="text-xs text-muted-foreground">进度 0/1</p>
          ) : started ? (
            <Button className="w-full" variant="outline" asChild>
              <Link to="/">去和噜噜聊一句</Link>
            </Button>
          ) : (
            <Button className="w-full" variant="outline" disabled>还没开始</Button>
          )}
        </div>
      </div>
    </article>
  )
}

/** Shanghai is UTC+8 with no DST; the daily card flips at its midnight. */
function untilShanghaiMidnight(): number {
  const local = new Date(Date.now() + 8 * 60 * 60_000)
  const next = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - 8 * 60 * 60_000
  return next - Date.now() + 50
}

export function ActivitiesPage() {
  const client = useQueryClient()
  const activities = useActivities()
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const arm = (): void => {
      timer = setTimeout(() => {
        void client.invalidateQueries({ queryKey: activitiesKey })
        arm()
      }, untilShanghaiMidnight())
    }
    arm()
    return () => clearTimeout(timer)
  }, [client])
  const pets = usePets()
  const potions = usePotions()
  const drink = useDrinkPotion()
  const [pending, setPending] = useState<Potion | null>(null)
  const [petId, setPetId] = useState('')
  const [error, setError] = useState('')
  const active = (pets.data ?? []).filter((pet) => pet.status === 'active')

  const claimed = async (rewards: Claimed[]): Promise<void> => {
    const reward = rewards.find((one) => one.type === 'potion' && one.delivered)
    if (!reward?.transformId) return
    const fresh = (await potions.refetch()).data ?? []
    const potion = fresh.find((one) => one.transformId === reward.transformId && one.status === 'unused')
    if (!potion) return
    setPetId(active[0]?.id ?? '')
    setError('')
    setPending(potion)
  }

  const give = (): void => {
    if (!pending) return
    drink.mutate(
      { potionId: pending.id, petId },
      {
        onSuccess: () => {
          toast.success('开始拍了，好了会加进它的动作')
          setPending(null)
        },
        onError: (failure) => setError(`${petError(failure).title}：${petError(failure).hint}`),
      },
    )
  }


  const sorted = [...(activities.data ?? [])].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

  return (
    <div className="mx-auto max-w-3xl px-4 py-4">
      {activities.isPending && <div className="grid gap-3 sm:grid-cols-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}</div>}
      {activities.isError && <ErrorState error={activities.error} onRetry={() => void activities.refetch()} />}
      {activities.isSuccess && sorted.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-14 text-muted-foreground">
          <CalendarOff className="size-8" />
          <p className="text-sm">现在没有活动</p>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {sorted.map((activity) => <ActivityCard key={activity.id} activity={activity} onClaimed={(rewards) => void claimed(rewards)} />)}
      </div>
      <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent className="max-w-lg">
          <DialogTitle className="pr-3">「{pending?.transform?.name ?? '这瓶药水'}」给谁喝？</DialogTitle>
          <DialogDescription>这瓶喝完就没了，会多一段它的动作。</DialogDescription>
          <DrinkStage
            pets={active}
            petId={petId}
            onPet={setPetId}
            effectName={pending?.transform?.name ?? '药水'}
            effectPortrait={pending?.transform?.portrait}
            effectClip={pending?.transform?.clips[0]}
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>以后再说</Button>
            <Button disabled={petId === '' || drink.isPending} onClick={give}>
              {drink.isPending && <Spinner />} 喝药水
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
