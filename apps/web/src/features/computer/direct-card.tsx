import { useState, useSyncExternalStore } from 'react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { disableDirect, directState, enableDirect, noteDirectFailure, probe, subscribeDirect } from '@/lib/direct'

/** One-line offer while Chrome still needs the local-network permission. */
export function DirectCard() {
  const state = useStore()
  const [busy, setBusy] = useState(false)
  if (state.status === 'ready') return null
  if (state.status === 'ask') {
    return (
      <div className="flex shrink-0 items-center gap-2 border-b bg-info/5 px-3 py-1.5 text-[12px] text-muted-foreground">
        <span className="min-w-0 flex-1">在公司网络里，可以直连盒子，画面和文件更快。</span>
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void enableDirect().finally(() => setBusy(false))
          }}
        >
          {busy ? <Spinner className="size-3" /> : null} 开启直连
        </Button>
        <Button size="xs" variant="ghost" onClick={disableDirect}>
          不用了
        </Button>
      </div>
    )
  }
  if (state.status === 'unavailable') {
    return (
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[12px] text-muted-foreground">
        <span className="min-w-0 flex-1">直连不可用（{state.reason ?? '探测失败'}），已走中转。</span>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => {
          setBusy(true)
          void probe().finally(() => setBusy(false))
        }}>
          重试
        </Button>
      </div>
    )
  }
  return null
}

function useStore() {
  return useSyncExternalStore(subscribeDirect, directState)
}

void noteDirectFailure
