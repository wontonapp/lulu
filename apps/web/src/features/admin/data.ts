import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { useLive } from '@/features/events/live'
import { api } from '@/lib/api'
import type { Quota, Schedule, Task, User } from '@/lib/types'

/** Shapes follow A2's sandboxd `/stats` (packages/sandbox/src/types.ts) as relayed by the API. */
export interface SandboxRow {
  sandboxId: string
  taskId?: string
  userId?: string
  username?: string
  tier: string
  state: string
  cpu?: number
  memoryMb?: number
  cpuPercent?: number
  memoryBytes?: number
  ageMs?: number
  idleMs?: number
  paused?: boolean
}

export interface PoolInfo {
  warm?: Record<string, number>
  queue?: number
  limits?: { maxSandboxes?: number; maxTotalCpu?: number; maxTotalMemoryMb?: number }
  used?: { sandboxes?: number; cpu?: number; memoryMb?: number }
}

/** Accepts A1's `/api/admin/overview` and A2's sandboxd `/stats` shapes. */
export interface Overview {
  host?: string | { memTotalBytes?: number; memAvailableBytes?: number; load1?: number; load5?: number; cpus?: number; diskTotalBytes?: number; diskFreeBytes?: number }
  cpu?: { cores?: number; load?: number[] }
  memory?: { total?: number; used?: number; free?: number }
  uptimeSec?: number
  exec?: { mode?: string }
  sandboxd?: { pool?: PoolInfo }
  pool?: {
    warm?: Record<string, number>
    queue?: number
    limits?: { maxSandboxes?: number; maxTotalCpu?: number; maxTotalMemoryMb?: number }
    used?: { sandboxes?: number; cpu?: number; memoryMb?: number }
  }
  disk?: { totalBytes?: number; freeBytes?: number; usedBytes?: number }
  egress?: { ip: string | null; at: string | null; reason: string }
  public?: { enabled: boolean; cert: string; days: number | null; notAfter: string | null; static: boolean }
  direct?: {
    ready: boolean
    certOk: boolean
    reason: string | null
    checkedAt: number
    dns: { kind: string; localIp?: string; dns?: Record<string, string[]>; at?: number; reason?: string }
  }
  tasks?: { running?: number; queued?: number; total?: number; failedToday?: number } | number
  queue?: number | { length?: number }
  sandboxes?: SandboxRow[] | number
}

export interface AdminUser extends User {
  /** Leftover guest row; it cannot sign in any more. */
  anonymous?: boolean
  usage?: { bytes?: number; quotaBytes?: number; runningTasks?: number }
}

function listOf<T>(body: unknown, key: string): T[] {
  if (Array.isArray(body)) return body as T[]
  if (body && typeof body === 'object' && Array.isArray((body as Record<string, unknown>)[key])) return (body as Record<string, T[]>)[key]!
  return []
}

export function useOverview() {
  const live = useLive()
  return useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Overview>('/api/admin/overview'), refetchInterval: live ? false : 3_000, retry: false })
}

/** A2's `/stats` relayed by the API: sandbox rows plus the pool water level. */
export function useSandboxes() {
  const live = useLive()
  return useQuery({
    queryKey: ['admin', 'sandboxes'],
    queryFn: async () => {
      const body = await api<unknown>('/api/admin/sandboxes')
      const pool = body && typeof body === 'object' && 'pool' in body ? ((body as { pool?: PoolInfo }).pool ?? null) : null
      return { rows: listOf<SandboxRow>(body, 'sandboxes'), pool }
    },
    refetchInterval: live ? false : 2_000,
    retry: false,
  })
}

/** Warm-pool containers belong to nobody yet; sandboxd marks them with this id. */
export const isWarm = (row: SandboxRow): boolean => row.taskId === 'warm' || row.userId === 'warm'

export function useAdminUsers() {
  return useQuery({
    queryKey: ['admin', 'users'],
    queryFn: async () => listOf<AdminUser>(await api<unknown>('/api/admin/users'), 'users'),
    retry: false,
  })
}

export function useStorageUsage() {
  return useQuery({
    queryKey: ['admin', 'usage'],
    queryFn: async () => listOf<{ userId: string; bytes: number; quotaBytes: number }>(await api<unknown>('/api/admin/usage'), 'users'),
    retry: false,
    staleTime: 30_000,
  })
}

export interface CacheHit {
  input: number
  cached: number
  hit: number
}

export function useCacheHit() {
  const live = useLive()
  return useQuery({
    queryKey: ['admin', 'cache'],
    queryFn: () => api<{ first: CacheHit; follow: CacheHit; turn: CacheHit }>('/api/admin/cache'),
    refetchInterval: live ? false : 60_000,
    retry: false,
  })
}

export function useAdminTasks() {
  const live = useLive()
  return useQuery({
    queryKey: ['admin', 'tasks'],
    queryFn: async () => listOf<Task>(await api<unknown>('/api/admin/tasks'), 'tasks'),
    refetchInterval: live ? false : 5_000,
    retry: false,
  })
}

export function useAdminSchedules() {
  const live = useLive()
  return useQuery({
    queryKey: ['admin', 'schedules'],
    queryFn: async () => listOf<Schedule>(await api<unknown>('/api/admin/schedules'), 'schedules'),
    refetchInterval: live ? false : 30_000,
  })
}

export function useAdminScheduleStatus() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'paused' }) =>
      api<{ schedule: Schedule }>(`/api/admin/schedules/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['admin', 'schedules'] }),
  })
}

export interface Sample {
  t: number
  cpu: number
  mem: number
}

/**
 * Client-side ring of samples per sandbox, fed by the 2 s poll. Keyed on the
 * fetch time: React Query keeps the same `rows` object when nothing changed,
 * and a flat line is still a sample.
 */
/** Charts show the last five minutes on a time axis, so a fresh page grows in from the right. */
export const CHART_WINDOW = ([, max]: readonly [number, number]): [number, number] => [max - 300_000, max]

export function useSandboxHistory(rows: SandboxRow[] | undefined, fetchedAt: number, keep = 90): Record<string, Sample[]> {
  const ref = useRef<Record<string, Sample[]>>({})
  const [snapshot, setSnapshot] = useState<Record<string, Sample[]>>({})
  useEffect(() => {
    if (!rows) return
    const now = Date.now()
    const next: Record<string, Sample[]> = {}
    for (const row of rows) {
      const prev = ref.current[row.sandboxId] ?? []
      const sample = { t: now, cpu: row.cpuPercent ?? 0, mem: (row.memoryBytes ?? 0) / 1024 / 1024 }
      next[row.sandboxId] = [...prev, sample].slice(-keep)
    }
    ref.current = next
    setSnapshot(next)
  }, [rows, fetchedAt, keep])
  return snapshot
}

const n = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

export interface MachineNumbers {
  hostname: string | null
  cpus: number | null
  load1: number | null
  memTotal: number | null
  memUsed: number | null
  diskTotal: number | null
  diskUsed: number | null
  running: number
  queued: number
  failedToday: number | null
  execMode: string | null
  pool: PoolInfo | null
}

export function machine(o: Overview): MachineNumbers {
  const host = typeof o.host === 'object' ? o.host : undefined
  const memTotal = n(o.memory?.total) ?? n(host?.memTotalBytes)
  const memUsed = n(o.memory?.used) ?? (memTotal !== null && n(host?.memAvailableBytes) !== null ? memTotal - host!.memAvailableBytes! : null)
  const diskTotal = n(o.disk?.totalBytes) ?? n(host?.diskTotalBytes)
  const diskUsed = n(o.disk?.usedBytes) ?? (diskTotal !== null ? diskTotal - (n(o.disk?.freeBytes) ?? n(host?.diskFreeBytes) ?? diskTotal) : null)
  const tasks = typeof o.tasks === 'object' ? o.tasks : undefined
  return {
    hostname: typeof o.host === 'string' ? o.host : null,
    cpus: n(o.cpu?.cores) ?? n(host?.cpus),
    load1: n(o.cpu?.load?.[0]) ?? n(host?.load1),
    memTotal,
    memUsed,
    diskTotal,
    diskUsed,
    running: n(tasks?.running) ?? (typeof o.tasks === 'number' ? o.tasks : 0),
    queued: n(tasks?.queued) ?? (typeof o.queue === 'number' ? o.queue : 0),
    failedToday: n(tasks?.failedToday),
    execMode: o.exec?.mode ?? null,
    pool: o.pool ?? o.sandboxd?.pool ?? null,
  }
}

export function useHostHistory(overview: Overview | undefined, keep = 120): { t: number; load: number; mem: number }[] {
  const [samples, setSamples] = useState<{ t: number; load: number; mem: number }[]>([])
  useEffect(() => {
    if (!overview) return
    const m = machine(overview)
    if (m.cpus === null && m.memTotal === null) return
    const memPct = m.memTotal && m.memUsed !== null ? (m.memUsed / m.memTotal) * 100 : 0
    const loadPct = m.cpus && m.load1 !== null ? (m.load1 / m.cpus) * 100 : 0
    setSamples((prev) => [...prev, { t: Date.now(), load: loadPct, mem: memPct }].slice(-keep))
  }, [overview, keep])
  return samples
}

export type { Quota }
