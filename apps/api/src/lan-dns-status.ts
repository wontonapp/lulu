import { readFileSync } from 'node:fs'

/** Status the LAN DNS daemon leaves in data/run; the API only reads it. */
export type SyncState =
  | { kind: 'unconfigured'; reason: string }
  | { kind: 'ok'; localIp: string; dns: Record<string, string[]>; at: number }
  | { kind: 'failed'; localIp: string; dns: Record<string, string[]>; at: number; category: string; reason: string }

const STALE_MS = 15 * 60_000

/**
 * Reads the daemon's status file. A missing or unreadable file means the
 * daemon has not run yet; a state older than three daemon cycles is treated
 * as failed so readiness does not trust a dead daemon.
 */
export function readLanDnsState(file: string, now = Date.now()): SyncState {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { kind: 'unconfigured', reason: 'DNS 同步服务还没写状态' }
  }
  if (typeof parsed !== 'object' || parsed === null) return { kind: 'unconfigured', reason: 'DNS 同步状态读不懂' }
  const state = parsed as { kind?: unknown; reason?: unknown; localIp?: unknown; category?: unknown; at?: unknown; dns?: unknown }
  if (state.kind === 'unconfigured') {
    return { kind: 'unconfigured', reason: typeof state.reason === 'string' ? state.reason : 'DNS 没配置' }
  }
  if (state.kind !== 'ok' && state.kind !== 'failed') return { kind: 'unconfigured', reason: 'DNS 同步状态读不懂' }
  const at = typeof state.at === 'number' ? state.at : 0
  const localIp = typeof state.localIp === 'string' ? state.localIp : ''
  const dns = typeof state.dns === 'object' && state.dns !== null ? (state.dns as Record<string, string[]>) : {}
  if (now - at > STALE_MS) return { kind: 'failed', localIp, dns, at, category: 'stale', reason: 'DNS 同步状态很久没更新' }
  if (state.kind === 'ok') return { kind: 'ok', localIp, dns, at }
  const category = typeof state.category === 'string' ? state.category : 'other'
  return { kind: 'failed', localIp, dns, at, category, reason: typeof state.reason === 'string' ? state.reason : 'DNS 同步失败' }
}
