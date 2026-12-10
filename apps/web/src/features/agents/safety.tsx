import { FoldGroup } from '@/components/fold-group'
import { RotateCcw, Server, ShieldRow } from '@/components/icons'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'

import { api } from '@/lib/api'
import type { StatusNote } from '@cellar/shared'

interface SafetyEvent {
  id: string
  kind: string
  detail: string | null
  excerpt: string | null
  requesterName: string | null
  at: number
}

interface SafetyDigest {
  sourceKind: 'group' | 'dm'
  sourceId: string
  sourceName: string
  count: number
  lastAt: number
  events: SafetyEvent[]
}

export function useSafetyDigest(enabled: boolean) {
  return useQuery({
    queryKey: ['safety-digest'],
    queryFn: () => api<{ items: SafetyDigest[] }>('/api/agent/safety-digest'),
    enabled,
    staleTime: 30_000,
  })
}

const clock = (at: number): string => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
const kindWord: Record<string, string> = { unavailable: '检查不可用', restore: '已解除', stop: '暂停回复' }

function Row({ item }: { item: SafetyDigest }) {
  return (
    <FoldGroup
      icon={<ShieldRow className="size-3.5 shrink-0 text-warn" />}
      title={`${item.sourceName} · ${item.count} 次`}
      aside={<span className="shrink-0 text-muted-foreground">{clock(item.lastAt)}</span>}
    >
      <ol className="space-y-1 px-8 pb-2 text-[11px] text-muted-foreground">
        {item.events.map((event) => (
          <li key={event.id} className="flex gap-2">
            <span className="shrink-0">{clock(event.at)}</span>
            <span className="shrink-0">{kindWord[event.kind] ?? event.kind}</span>
            <span className="min-w-0 truncate">{[event.requesterName, event.detail, event.excerpt].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ol>
    </FoldGroup>
  )
}

export function SafetyDigestBar({ items }: { items: SafetyDigest[] }) {
  if (items.length === 0) return null
  return <div data-safety-digest className="pointer-events-auto mx-auto w-full max-w-3xl rounded-lg border bg-card/95 text-xs shadow-sm">{items.map((item) => <Row key={`${item.sourceKind}:${item.sourceId}`} item={item} />)}</div>
}

function statusLook(kind: string): { icon: ReactNode; tone: string } {
  if (kind === 'restart') return { icon: <Server className="size-3.5 shrink-0" />, tone: 'text-info' }
  if (kind === 'safety_restored') return { icon: <RotateCcw className="size-3.5 shrink-0" />, tone: 'text-ok' }
  return { icon: <ShieldRow className="size-3.5 shrink-0" />, tone: 'text-warn' }
}

export function StatusStrip({ notes }: { notes: StatusNote[] }) {
  const [, setTick] = useState(0)
  const now = Date.now()
  const alive = notes.filter((note) => !note.expiresAt || note.expiresAt > now).slice(0, 3)
  const next = alive.reduce<number | null>((soon, note) => note.expiresAt && (!soon || note.expiresAt < soon) ? note.expiresAt : soon, null)
  useEffect(() => {
    if (!next) return
    const timer = setTimeout(() => setTick((value) => value + 1), Math.max(0, next - Date.now()) + 100)
    return () => clearTimeout(timer)
  }, [next])
  if (alive.length === 0) return null
  return (
    <div data-status-strip className="flex flex-col gap-1">
      {alive.map((note) => {
        const look = statusLook(note.kind)
        return (
          <div key={`${note.agentId}:${note.kind}`} className={`flex items-center gap-1.5 rounded-full border bg-card/95 px-3 py-1 text-[11px] shadow-sm ${look.tone}`}>
            {look.icon}
            <span className="truncate">{note.text}</span>
          </div>
        )
      })}
    </div>
  )
}
