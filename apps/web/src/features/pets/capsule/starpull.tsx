import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'

export type Rarity = 'common' | 'rare' | 'hidden'

export interface StarPullHandle {
  play(prize: StarPrize): void
  reset(): void
}

export interface StarPrize {
  name: string
  line: string
  portrait: string | null
  rarity: Rarity
  duplicate: boolean
  owned: number
  total: number
  pet: boolean
  price?: number
  stars?: number
}

const TIER: Record<Rarity, number> = { common: 1, rare: 3, hidden: 5 }

/** The upstream Star Pull page, served from public/ and told what the server drew. */
export function StarPull({
  ref,
  onDraw,
  onKeep,
  onAction,
  onUnavailable,
  onDone,
  owned,
  total,
  price,
  canPay,
  active,
}: {
  ref: Ref<StarPullHandle>
  onDraw: () => void
  onKeep: () => void
  onAction: (action: 'send' | 'trade' | 'sell') => void
  onUnavailable: () => void
  onDone: () => void
  owned: number
  total: number
  price: number
  canPay: boolean
  active: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const ready = useRef(false)
  const watch = useRef<number | undefined>(undefined)
  const pending = useRef<StarPrize | null>(null)
  const [loaded, setLoaded] = useState(false)
  const callbacks = useRef({ onDraw, onKeep, onAction, onUnavailable, onDone })
  callbacks.current = { onDraw, onKeep, onAction, onUnavailable, onDone }
  const latest = useRef({ owned, total, price, canPay })
  latest.current = { owned, total, price, canPay }
  const clearWatch = (): void => { window.clearTimeout(watch.current); watch.current = undefined }
  const armWatch = (): void => { clearWatch(); watch.current = window.setTimeout(() => callbacks.current.onUnavailable(), 60_000) }

  useEffect(() => {
    const timeout = window.setTimeout(() => callbacks.current.onUnavailable(), 4_000)
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return
      if (event.origin !== window.location.origin) return
      if (event.data?.type === 'ready') {
        ready.current = true
        setLoaded(true)
        clearTimeout(timeout)
        const current = latest.current
        frame.current?.contentWindow?.postMessage({ type: 'init', ...current }, window.location.origin)
        const prize = pending.current
        if (prize) {
          pending.current = null
          armWatch()
          frame.current?.contentWindow?.postMessage({ type: 'play', ...prize, price: current.price, canPay: current.canPay, isNew: !prize.duplicate, tier: TIER[prize.rarity], url: prize.portrait, actions: prize.pet }, window.location.origin)
        }
      }
      if (event.data?.type === 'draw') callbacks.current.onDraw()
      if (event.data?.type === 'again') callbacks.current.onDraw()
      if (event.data?.type === 'keep') callbacks.current.onKeep()
      if (event.data?.type === 'done') { clearWatch(); callbacks.current.onDone() }
      if (event.data?.type === 'error') { clearWatch(); callbacks.current.onUnavailable() }
      if (event.data?.type === 'send' || event.data?.type === 'trade' || event.data?.type === 'sell') callbacks.current.onAction(event.data.type)
    }
    window.addEventListener('message', receive)
    return () => {
      clearTimeout(timeout)
      clearWatch()
      window.removeEventListener('message', receive)
    }
  }, [])

  useEffect(() => {
    if (!ready.current) return
    frame.current?.contentWindow?.postMessage({ type: 'update', price, canPay }, window.location.origin)
  }, [canPay, price])

  useImperativeHandle(ref, () => ({
    play: (prize) => {
      if (!ready.current) { pending.current = prize; return }
      armWatch()
      const current = latest.current
      frame.current?.contentWindow?.postMessage({ type: 'play', ...prize, price: current.price, canPay: current.canPay, isNew: !prize.duplicate, tier: TIER[prize.rarity], url: prize.portrait, actions: prize.pet }, window.location.origin)
    },
    reset: () => { clearWatch(); frame.current?.contentWindow?.postMessage({ type: 'reset' }, window.location.origin) },
  }))

  return (
    <div className={active ? 'fixed inset-x-0 top-0 z-50 overflow-hidden bg-white' : 'relative h-[min(560px,68vh)] min-h-[420px] overflow-hidden rounded-lg bg-transparent'} style={active ? { height: 'calc(100dvh + 16px)' } : { colorScheme: 'light' }}>
      <iframe
        ref={frame}
        src="/star-pull/index.html"
        title="扭蛋机"
        className="size-full border-0" style={{ colorScheme: 'light' }}
        onLoad={() => { setLoaded(true); const doc = frame.current?.contentDocument; if (doc) { for (const node of [doc.documentElement, doc.body, doc.querySelector<HTMLElement>('.app')]) if (node) node.style.background = 'transparent' } }}
      />
      {!loaded && <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">正在打开扭蛋机…</div>}
    </div>
  )
}
