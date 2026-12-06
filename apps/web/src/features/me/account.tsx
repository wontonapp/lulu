import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Monitor, Moon, Sun } from '@/components/icons'

import { Progress } from '@/components/ui/progress'
import { displayName, useLogout, useMe } from '@/features/auth/session'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useTheme } from '@/lib/theme'

export interface StorageUsage {
  bytes: number
  quotaBytes: number
}

export const THEME_CHOICES = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
] as const

/** Tasks that take a concurrency slot. */
export function countRunning(tasks: readonly { status: string }[]): number {
  return tasks.filter((task) => task.status === 'running' || task.status === 'waiting_user').length
}

/** Share of the storage quota (0–1) from which the page and menu warn. */
export const STORAGE_ALERT_RATIO = 0.9

/** True once storage reaches the warning share; unlimited quotas never warn. */
export function storageAlert(bytes: number, quotaBytes: number): boolean {
  return quotaBytes > 0 && bytes / quotaBytes >= STORAGE_ALERT_RATIO
}

/** The signed-in account, its usage and actions; shared by the sidebar menu and the me page. */
export function useAccount(tasks: readonly { status: string }[]) {
  const me = useMe()
  const { theme, setTheme } = useTheme()
  const usage = useQuery({
    queryKey: ['storage-usage'],
    queryFn: () => api<StorageUsage>('/api/storage/usage'),
    retry: false,
    staleTime: 30_000,
  })
  const logout = useLogout()
  const user = me.data
  return {
    user,
    name: displayName(user),
    running: countRunning(tasks),
    maxConcurrent: user?.quota?.maxConcurrentTasks ?? 10,
    quotaBytes: usage.data?.quotaBytes ?? user?.quota?.maxStorageBytes ?? 0,
    usage,
    theme,
    setTheme,
    logout,
  }
}

function Meter({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono">{text}</span>
      </div>
      <Progress value={pct} className="h-1" />
    </div>
  )
}

/** Concurrent slots and storage against their limits. */
export function UsageMeters({ running, maxConcurrent, quotaBytes, usage }: { running: number; maxConcurrent: number; quotaBytes: number; usage: UseQueryResult<StorageUsage> }) {
  return (
    <div className="space-y-3">
      <Meter label="同时运行" value={running} max={maxConcurrent} text={`${running} / ${maxConcurrent}`} />
      {usage.data ? (
        <Meter
          label="存储"
          value={usage.data.bytes}
          max={quotaBytes}
          text={`${formatBytes(usage.data.bytes)} / ${quotaBytes ? formatBytes(quotaBytes) : '不限'}`}
        />
      ) : (
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-muted-foreground">存储</span>
          <span className="text-muted-foreground">{usage.isPending ? '读取中…' : describeError(usage.error).title}</span>
        </div>
      )}
    </div>
  )
}
