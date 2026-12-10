import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { parsePick, trustedPickMessage, type PreviewPick } from '@/lib/pick'
import { cn } from '@/lib/utils'

type Support = 'unknown' | 'yes' | 'no'

/**
 * The sandboxed frame every preview lives in. Without allow-same-origin the
 * page is an opaque origin: messages go to '*', and only the frame's window is
 * trusted on the way back.
 */
export function SandboxFrame({
  url,
  title,
  frameRef,
  picking,
  className,
  onLoad,
}: {
  url: string
  title: string
  frameRef?: RefObject<HTMLIFrameElement | null>
  picking?: boolean
  className?: string
  onLoad?: () => void
}) {
  return (
    <iframe
      ref={frameRef}
      src={url}
      title={title}
      onLoad={onLoad}
      className={cn('min-h-0 w-full flex-1 bg-white', picking && 'cursor-crosshair', className)}
      sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
      allow="local-network"
    />
  )
}

/** Pick mode and the probe that tells whether the page loaded its picker. */
export function usePickBridge(frameRef: RefObject<HTMLIFrameElement | null>, url: string, pageId: string | undefined, onPick?: (pick: PreviewPick) => void) {
  const [picking, setPicking] = useState(false)
  const [support, setSupport] = useState<Support>('unknown')
  const [note, setNote] = useState<string | null>(null)
  const pickingRef = useRef(false)
  pickingRef.current = picking

  const post = useCallback((message: Record<string, unknown>) => {
    // Opaque origin: a concrete targetOrigin would never match.
    frameRef.current?.contentWindow?.postMessage(message, '*')
  }, [frameRef])

  useEffect(() => {
    if (!url) return
    const frame = frameRef.current
    setSupport('unknown')
    setPicking(false)
    const onMessage = (event: MessageEvent): void => {
      if (!trustedPickMessage(event, frame ?? null)) return
      const data = event.data as { type?: string; pick?: unknown } | null
      if (!data) return
      if (data.type === 'zing:ready') {
        setSupport('yes')
        return
      }
      if (data.type === 'zing:cancelled') {
        setPicking(false)
        return
      }
      if (data.type !== 'zing:picked' || !pickingRef.current) return
      const pick = parsePick(data.pick)
      if (pick && pageId) pick.pageId = pageId
      setPicking(false)
      if (!pick) {
        setNote('没选上这块内容，再选一次')
        return
      }
      setNote(null)
      onPick?.(pick)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [url, frameRef, onPick])

  const probe = useCallback(() => {
    setSupport('unknown')
    let tries = 0
    const send = (): void => {
      tries += 1
      post({ type: 'zing:probe' })
      if (tries < 3) setTimeout(send, 300)
    }
    send()
    setTimeout(() => setSupport((current) => (current === 'unknown' ? 'no' : current)), 1_500)
  }, [post])

  useEffect(() => {
    if (!picking) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setPicking(false)
      post({ type: 'zing:pick', on: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picking, post])

  const toggle = (): void => {
    if (picking) {
      setPicking(false)
      post({ type: 'zing:pick', on: false })
      return
    }
    if (support !== 'yes') {
      setNote('这个网页暂不支持点选')
      return
    }
    setNote(null)
    setPicking(true)
    post({ type: 'zing:pick', on: true })
  }

  return { picking, support, note, probe, toggle }
}
