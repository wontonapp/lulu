import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { OnboardingCard } from '@cellar/shared'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Check, Clock } from '@/components/icons'
import { PlatformIcon } from '@/components/platform-icons'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'

interface GuideItem {
  key: string
  state: 'open' | 'asked' | 'done' | 'skipped'
}

interface Guide {
  needed: boolean
  items: GuideItem[]
  quiet: string
  platforms: { id: string; title: string; linked: boolean }[]
}

const guideKey = ['onboarding-guide'] as const

function useGuide() {
  return useQuery({
    queryKey: guideKey,
    queryFn: () => api<Guide>('/api/onboarding'),
    refetchOnWindowFocus: true,
  })
}

function useAction() {
  const client = useQueryClient()
  return async (path: string, body: Record<string, unknown>): Promise<boolean> => {
    try {
      await api(path, { method: 'POST', body })
      await client.invalidateQueries({ queryKey: guideKey })
      return true
    } catch (error) {
      const copy = describeError(error)
      toast.error(copy.title, { description: copy.hint })
      return false
    }
  }
}

const LINK: Record<string, string> = {
  wechat: '/settings/connect/wechat?next=/',
}

function connectTo(id: string): string {
  return LINK[id] ?? `/settings/connect/catalog/${encodeURIComponent(id)}/install?next=/`
}

export function QuickReplies({ items, expired, onSend }: { items: string[]; expired?: boolean; onSend: (text: string) => Promise<void> }) {
  if (expired) return null
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {items.map((item) => (
        <button
          key={item}
          type="button"
          className="max-w-full rounded-3xl border bg-card px-3 py-1 text-left text-sm text-foreground transition-colors hover:bg-muted"
          onClick={() => void onSend(item)}
        >
          {item}
        </button>
      ))}
    </div>
  )
}

/** Three recommended platforms; rows link away and come back marked. */
export function PlatformsCard({ card }: { card: Extract<OnboardingCard, { kind: 'platforms' }> }) {
  const guide = useGuide()
  const act = useAction()
  const [busy, setBusy] = useState(false)
  const item = guide.data?.items.find((row) => row.key === 'platforms')
  const resolved = guide.data?.needed === false || item?.state === 'done' || item?.state === 'skipped'
  const linked = new Set(guide.data?.platforms.filter((row) => row.linked).map((row) => row.id))
  const titles = new Map(guide.data?.platforms.map((row) => [row.id, row.title]))
  if (guide.isPending) return <div className="my-1.5 h-40 w-full max-w-md animate-pulse rounded-xl border bg-card" data-card="platforms" />
  return (
    <div className="my-1.5 w-full max-w-md space-y-2 rounded-xl border bg-card p-3" data-card="platforms">
      {card.ids.map((id) => {
        const done = linked.has(id)
        return (
          <div key={id} className="flex items-center gap-3">
            <PlatformIcon id={id} className="size-8 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-sm">{titles.get(id) ?? id}</span>
            {done ? (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Check className="size-3.5" /> 已连上
              </span>
            ) : resolved ? (
              <span className="text-xs text-muted-foreground">没连</span>
            ) : (
              <Link to={connectTo(id)} className="rounded-full border px-3 py-1 text-sm hover:bg-muted">
                连上
              </Link>
            )}
          </div>
        )
      })}
      {!resolved && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
            setBusy(true)
            void act('/api/onboarding/platforms/skip', {}).finally(() => setBusy(false))
          }}>先不连</Button>
        </div>
      )}
    </div>
  )
}

/** Quiet window with the default filled in; 好 accepts it. */
export function QuietCard({ card }: { card: Extract<OnboardingCard, { kind: 'quiet' }> }) {
  const guide = useGuide()
  const act = useAction()
  const [from, setFrom] = useState(card.from)
  const [to, setTo] = useState(card.to)
  const [busy, setBusy] = useState(false)
  const item = guide.data?.items.find((row) => row.key === 'quiet')
  const saved = item?.state === 'done' ? guide.data?.quiet?.split('-') : undefined
  if (guide.isPending) return <div className="my-1.5 h-16 w-full max-w-md animate-pulse rounded-xl border bg-card" data-card="quiet" />
  if (guide.data?.needed === false && item?.state !== 'done') {
    return (
      <div className="my-1.5 flex w-full max-w-md items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm text-muted-foreground" data-card="quiet">
        <Clock className="size-4" /> 先按 {guide.data.quiet.split('-')[0]} 到 {guide.data.quiet.split('-')[1]}
      </div>
    )
  }
  if (item?.state === 'done' && saved) {
    return (
      <div className="my-1.5 flex w-full max-w-md items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm" data-card="quiet">
        <Clock className="size-4 text-muted-foreground" />
        <span>
          {saved[0]} 到 {saved[1]}
        </span>
        <Check className="ml-auto size-4" />
      </div>
    )
  }
  if (item?.state === 'skipped') {
    return (
      <div className="my-1.5 flex w-full max-w-md items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm text-muted-foreground">
        <Clock className="size-4" /> 先按 {card.from} 到 {card.to}
      </div>
    )
  }
  const save = async (): Promise<void> => {
    setBusy(true)
    await act('/api/onboarding/quiet', { from, to })
    setBusy(false)
  }
  return (
    <div className="my-1.5 flex w-full max-w-md flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm" data-card="quiet">
      <Clock className="size-4 shrink-0 text-muted-foreground" />
      <input
        inputMode="numeric"
        maxLength={5}
        value={from}
        aria-label="从"
        className="w-16 rounded-md border bg-background px-2 py-1 text-center font-mono"
        onChange={(event) => setFrom(event.target.value)}
      />
      <span className="text-muted-foreground">到</span>
      <input
        inputMode="numeric"
        maxLength={5}
        value={to}
        aria-label="到"
        className="w-16 rounded-md border bg-background px-2 py-1 text-center font-mono"
        onChange={(event) => setTo(event.target.value)}
      />
      <Button size="sm" className="ml-auto" disabled={busy} onClick={() => void save()}>好</Button>
      <button
        type="button"
        className="w-full text-left text-xs text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void act('/api/onboarding/skip', { key: 'quiet' }).finally(() => setBusy(false))
        }}
      >
        以后再说
      </button>
    </div>
  )
}
