import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'

import type { CapsuleTier, StageHandle } from './stage'

export type { CapsuleTier }

export interface CapsuleHandle {
  /** Plays one draw; resolves when the capsule is open. Resolves at once if the stage never loaded. */
  play(tier: CapsuleTier, portrait: string | null): Promise<void>
  reset(): void
}

/** The globe machine. three and the scene load with this component, not with the app shell. */
export function CapsuleMachine({
  tone,
  ref,
  disabled,
  onTurn,
  onUnavailable,
}: {
  tone: string
  ref: Ref<CapsuleHandle>
  disabled: boolean
  onTurn: () => void
  /** The stage could not start or lost its GL context (chunk failed to load, context refused or taken back). */
  onUnavailable: () => void
}) {
  const host = useRef<HTMLButtonElement>(null)
  const stage = useRef<Promise<StageHandle | null>>(Promise.resolve(null))
  const first = useRef(tone)
  const failed = useRef(onUnavailable)
  failed.current = onUnavailable

  useEffect(() => {
    let gone = false
    let handle: StageHandle | null = null
    stage.current = import('./stage')
      .then(({ mountStage }) => {
        if (gone || !host.current) return null
        handle = mountStage(host.current, first.current, () => failed.current())
        return handle
      })
      .catch(() => {
        if (!gone) failed.current()
        return null
      })
    return () => {
      gone = true
      handle?.release()
    }
  }, [])

  useEffect(() => {
    void stage.current.then((handle) => handle?.setTone(tone))
  }, [tone])

  useImperativeHandle(ref, () => ({
    play: async (tier, portrait) => {
      const handle = await stage.current
      host.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
      await handle?.play(tier, portrait)
    },
    reset: () => void stage.current.then((handle) => handle?.reset()),
  }), [])

  return (
    <button
      ref={host}
      type="button"
      className="relative mx-auto block aspect-[5/4] w-full max-w-sm rounded-2xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default"
      aria-label="扭一次"
      onClick={onTurn}
      disabled={disabled}
    />
  )
}
