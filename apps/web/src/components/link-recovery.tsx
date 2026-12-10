import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { classifyError } from '@/lib/api'
import { getNetworkState, subscribeNetwork } from '@/lib/network'

const RETRY_COOLDOWN_MS = 30_000

/** Once a confirmed outage is over, rerun the reads that failed in it. */
export function LinkRecovery(): null {
  const client = useQueryClient()
  useEffect(() => {
    let seen = 0
    let last = Date.now() - RETRY_COOLDOWN_MS
    let first = true
    let prevStatus = getNetworkState().status
    let timer: number | undefined
    let pendingAll = false
    const run = (onlyMe = false): void => {
      last = Date.now()
      void client.refetchQueries(
        {
          type: 'active',
          ...(onlyMe ? { queryKey: ['me'], exact: true } : { predicate: (query: { queryKey: readonly unknown[]; state: { status: string } }) => query.queryKey[0] === 'me' || query.state.status === 'error' }),
        },
        { cancelRefetch: false },
      )
    }
    const schedule = (onlyMe = false): void => {
      const wait = RETRY_COOLDOWN_MS - (Date.now() - last)
      if (!onlyMe) pendingAll = true
      if (wait <= 0) {
        if (timer !== undefined) {
          window.clearTimeout(timer)
          timer = undefined
        }
        const all = pendingAll
        pendingAll = false
        run(!all)
        return
      }
      if (timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        const all = pendingAll
        pendingAll = false
        if (getNetworkState().status === 'online') run(!all)
      }, wait)
    }
    const stop = subscribeNetwork(({ status, recovery }) => {
      const was = prevStatus
      prevStatus = status
      if (first) {
        first = false
        seen = recovery
        return
      }
      if (status !== 'online') return
      if (recovery !== seen) {
        seen = recovery
        schedule()
        return
      }
      if (was === 'online') return
      // A gateway failure can heal before the first probe; retry only `me`.
      const error = client.getQueryState(['me'])?.error
      const kind = error === null ? 'business' : classifyError(error)
      if (kind === 'transport' || kind === 'server') schedule(true)
    })
    return () => {
      stop()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [client])
  return null
}
