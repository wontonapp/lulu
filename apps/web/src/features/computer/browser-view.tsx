import { AppWindow, ChevronDown, Hand, Lock, MonitorPlay, RotateCcw, TriangleAlert } from '@/components/icons'
import { useCallback, useEffect, useRef, useState } from 'react'

import { ErrorDetails } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Textarea } from '@/components/ui/textarea'
import { useMe } from '@/features/auth/session'
import { useTaskDetail } from '@/features/tasks/queries'
import { api, isApiError } from '@/lib/api'
import type { TaskView } from '@/lib/task-view'
import { describeTool } from '@/lib/tools'
import { directUrl, noteDirectFailure } from '@/lib/direct'
import { cn } from '@/lib/utils'

type Quality = 'auto' | 'high' | 'smooth'
const QUALITY_COPY: Record<Quality, string> = { auto: '自动', high: '高清', smooth: '流畅' }
const QUALITY_KEY = 'atelier.browser.quality'

function storedQuality(): Quality {
  const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(QUALITY_KEY)
  return value === 'high' || value === 'smooth' ? value : 'auto'
}

const KEY_CODES: Record<string, number> = {
  Enter: 13,
  Backspace: 8,
  Tab: 9,
  Escape: 27,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
}

/**
 * Live browser: frames arrive over one WebSocket and input leaves over another,
 * so a backed-up picture never holds up a click. Type is injected through a
 * hidden input so phone keyboards and IMEs work; the client maps the scaled
 * canvas back to viewport pixels.
 */
export function BrowserView({ taskId, view, live }: { taskId: string | null; view: TaskView; live: boolean }) {
  const frame = view.frame
  const detail = useTaskDetail(taskId)
  const me = useMe()
  const canTakeOver = detail.data?.canEdit === true
  const usedBrowser = Object.values(view.tools).some((tool) => describeTool(tool.name, tool.args).surface === 'browser')

  const [quality, setQuality] = useState<Quality>(storedQuality)
  const [holding, setHolding] = useState(false)
  const [handoverOpen, setHandoverOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const screenRef = useRef<WebSocket | null>(null)
  const controlRef = useRef<WebSocket | null>(null)
  const holdRef = useRef(false)
  holdRef.current = holding
  const lastMove = useRef(0)
  const bytesIn = useRef(0)

  useEffect(() => {
    localStorage.setItem(QUALITY_KEY, quality)
  }, [quality])

  /* ---- picture ---- */
  const draw = useCallback(async (data: ArrayBuffer) => {
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      const bitmap = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
      bitmap.close()
    } catch {
      // A truncated frame is simply skipped.
    }
  }, [])

  useEffect(() => {
    if (!live || !taskId) {
      setConnected(false)
      return
    }
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = async (): Promise<void> => {
      if (closed) return
      const target = await directUrl(`/api/tasks/${encodeURIComponent(taskId)}/browser/screen?quality=${quality}`, taskId)
      if (closed) return
      const direct = /^https?:/.test(target)
      const url = new URL(target, location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      screenRef.current = ws
      ws.onopen = () => {
        setConnected(true)
        ws.send(JSON.stringify({ type: 'quality', value: quality }))
      }
      // The server can see its own backlog, but kernel buffers hide a slow
      // client; report the measured receive rate so auto can drop a tier early.
      const meter = setInterval(() => {
        const byps = bytesIn.current
        bytesIn.current = 0
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'bandwidth', byps }))
      }, 1_000)
      ws.onmessage = (event) => {
        if (typeof event.data === 'string') {
          try {
            const message = JSON.parse(event.data) as { type?: string; url?: string }
            if (message.type === 'meta' && typeof message.url === 'string') setUrl(message.url)
          } catch {
            // Ignore malformed metadata.
          }
          return
        }
        if (event.data instanceof ArrayBuffer) {
          bytesIn.current += event.data.byteLength
          void draw(event.data)
        }
      }
      ws.onclose = () => {
        clearInterval(meter)
        setConnected(false)
        if (!closed) retry = setTimeout(() => void connect(), 2_500)
      }
      ws.onerror = () => {
        if (direct) noteDirectFailure('实时画面连不上')
        ws.close()
      }
    }
    connect()
    return () => {
      closed = true
      clearTimeout(retry)
      screenRef.current?.close()
      screenRef.current = null
    }
  }, [live, taskId, quality, draw])

  /* ---- input channel ---- */
  useEffect(() => {
    if (!live || !holding || !taskId) return
    let closed = false
    let ws: WebSocket | null = null
    void directUrl(`/api/tasks/${encodeURIComponent(taskId)}/browser/input`, taskId).then((target) => {
      if (closed) return
      const url = new URL(target, location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      ws = new WebSocket(url)
      controlRef.current = ws
      ws.onclose = () => {
        if (controlRef.current === ws) setConnected(false)
      }
    })
    return () => {
      closed = true
      ws?.close()
      controlRef.current = null
    }
  }, [live, holding, taskId])

  const send = useCallback((message: Record<string, unknown>) => {
    const ws = controlRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
  }, [])

  const point = (event: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const canvas = canvasRef.current
    if (!canvas || canvas.width === 0) return null
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0) return null
    const scale = canvas.width / rect.width
    return { x: (event.clientX - rect.left) * scale, y: (event.clientY - rect.top) * scale }
  }

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!holdRef.current) return
    canvasRef.current?.setPointerCapture(event.pointerId)
    inputRef.current?.focus()
    const at = point(event)
    if (!at) return
    send(event.pointerType === 'touch' ? { type: 'touch', event: 'start', ...at } : { type: 'mouse', event: 'down', ...at })
  }

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!holdRef.current || (event.pointerType !== 'touch' && event.buttons === 0)) return
    const now = performance.now()
    if (now - lastMove.current < 30) return
    lastMove.current = now
    const at = point(event)
    if (!at) return
    send(event.pointerType === 'touch' ? { type: 'touch', event: 'move', ...at } : { type: 'mouse', event: 'move', ...at })
  }

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!holdRef.current) return
    const at = point(event)
    if (!at) return
    send(event.pointerType === 'touch' ? { type: 'touch', event: 'end', ...at } : { type: 'mouse', event: 'up', ...at })
  }

  const onWheel = (event: React.WheelEvent<HTMLCanvasElement>): void => {
    if (!holdRef.current) return
    event.preventDefault()
    const at = point(event)
    if (!at) return
    send({ type: 'wheel', ...at, deltaX: event.deltaX, deltaY: event.deltaY })
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    const keyCode = KEY_CODES[event.key]
    const combo = event.ctrlKey || event.metaKey || event.altKey
    if (keyCode === undefined && !combo) return
    event.preventDefault()
    const modifiers = (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)
    send({
      type: 'key',
      event: 'down',
      key: event.key,
      code: event.code,
      keyCode: keyCode ?? event.key.toUpperCase().charCodeAt(0),
      modifiers,
      ...(event.key === 'Enter' ? { text: '\r' } : {}),
    })
    send({ type: 'key', event: 'up', key: event.key, code: event.code, keyCode: keyCode ?? 0, modifiers })
  }

  const onInput = (event: React.FormEvent<HTMLInputElement>): void => {
    if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) return
    const target = event.currentTarget
    if (target.value !== '') {
      send({ type: 'text', text: target.value })
      target.value = ''
    }
  }

  /* ---- takeover ---- */
  const active = view.takeover.active || holding
  const mine = view.takeover.active ? view.takeover.by === (me.data?.displayName || me.data?.username) : true

  const startTakeover = async (): Promise<void> => {
    if (!taskId) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/tasks/${encodeURIComponent(taskId)}/browser/takeover`, { method: 'POST', body: {} })
      setHolding(true)
      setTimeout(() => inputRef.current?.focus(), 50)
    } catch (failure) {
      setError(isApiError(failure, 'conflict') || isApiError(failure, 'forbidden') ? (failure as Error).message : '接管没成功，稍后再试')
    } finally {
      setBusy(false)
    }
  }

  const handover = async (): Promise<void> => {
    if (!taskId) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/tasks/${encodeURIComponent(taskId)}/browser/handover`, { method: 'POST', body: { note } })
      setHandoverOpen(false)
      setNote('')
      setHolding(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '交还没成功，稍后再试')
    } finally {
      setBusy(false)
    }
  }

  const currentUrl = url ?? frame?.url ?? null
  const browserReady = Object.values(view.sandboxes).some((sandbox) => sandbox.tier === 'L2' && sandbox.state === 'ready')
  const failed = currentUrl?.startsWith('chrome-error://') ?? false
  const lastBrowserError = failed
    ? Object.values(view.tools)
        .filter((tool) => describeTool(tool.name, tool.args).surface === 'browser' && tool.ok === false && tool.error)
        .sort((a, b) => b.seq - a.seq)[0]?.error
    : undefined

  if (!live && !frame) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AppWindow />
          </EmptyMedia>
          <EmptyTitle>{usedBrowser ? '浏览器还没接通' : '还没有用到浏览器'}</EmptyTitle>
          <EmptyDescription>
            {usedBrowser ? '噜噜打开了网页，画面还没传过来。' : '噜噜打开网页时，这里会显示画面。'}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/40">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-card px-3">
        <span className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-muted-foreground/25" />
          <span className="size-2.5 rounded-full bg-muted-foreground/25" />
          <span className="size-2.5 rounded-full bg-muted-foreground/25" />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
          {currentUrl?.startsWith('https://') && <Lock className="size-3 shrink-0" />}
          <span className={failed ? 'truncate text-warn' : 'truncate'}>{failed ? '页面没打开' : (currentUrl ?? '—')}</span>
        </span>
        {live && (
          <span className={cn('flex items-center gap-1.5 text-[11px] font-medium', connected ? 'text-seal' : 'text-muted-foreground')}>
            <span className={cn('size-1.5 rounded-full', connected ? 'animate-breathe bg-seal' : 'bg-muted-foreground/40')} />
            {connected ? '实时' : '接通中'}
          </span>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[11px] text-muted-foreground">
              <MonitorPlay className="size-3.5" /> {QUALITY_COPY[quality]} <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={quality} onValueChange={(value) => setQuality(value as Quality)}>
              <DropdownMenuRadioItem value="auto">自动（网络差时降清晰度）</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="high">高清</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="smooth">流畅</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {live && canTakeOver && browserReady && !active && (
          <Button size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={() => void startTakeover()} disabled={busy}>
            <Hand className="size-3.5" /> 接管
          </Button>
        )}
        {live && active && mine && (
          <Button size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={() => setHandoverOpen(true)} disabled={busy}>
            交还
          </Button>
        )}
        {live && active && !mine && <span className="text-[11px] text-warn">{view.takeover.by} 正在操作</span>}
        {live && !canTakeOver && !active && <span className="text-[11px] text-muted-foreground">主人可接管</span>}
      </div>

      {live && active && mine && (
        <div className="flex shrink-0 items-center gap-2 border-b border-info/30 bg-info/8 px-3 py-1.5 text-[11px] text-info" data-kubai-trigger>
          <Hand className="size-3.5" />
          <span className="flex-1">你在操作浏览器，弄完点“交还”。</span>
          <button className="rounded border border-info/30 px-1.5 py-0.5" onClick={() => inputRef.current?.focus()}>
            键盘
          </button>
        </div>
      )}
      {error && <div className="shrink-0 border-b border-warn/40 bg-warn/10 px-3 py-1.5 text-[11px] text-warn">{error}</div>}

      {failed ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TriangleAlert className="text-warn" />
            </EmptyMedia>
            <EmptyTitle>浏览器没能打开这个网页</EmptyTitle>
            <EmptyDescription>可能是网址打不开，或者执行环境连不上外网。</EmptyDescription>
          </EmptyHeader>
          <ErrorDetails detail={lastBrowserError} />
        </Empty>
      ) : (
        <div className="relative grid min-h-0 flex-1 place-items-center overflow-auto p-3">
          {live ? (
            <>
              {!connected && frame && (
                <img
                  src={`data:${frame.mime};base64,${frame.data}`}
                  alt=""
                  className="pointer-events-none absolute max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] rounded border bg-white object-contain opacity-60 shadow-sm"
                />
              )}
              <canvas
                ref={canvasRef}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onWheel={onWheel}
                className={cn(
                  'max-h-full max-w-full rounded border bg-white object-contain shadow-sm',
                  active && mine ? 'cursor-crosshair ring-2 ring-info/50' : 'cursor-default',
                )}
                style={{ touchAction: 'none' }}
              />
              <input
                ref={inputRef}
                onKeyDown={onKeyDown}
                onInput={onInput}
                onCompositionEnd={(event) => {
                  const target = event.currentTarget
                  if (target.value !== '') {
                    send({ type: 'text', text: target.value })
                    target.value = ''
                  }
                }}
                aria-label="浏览器键盘输入"
                className="pointer-events-none absolute size-px opacity-0"
              />
              {active && mine && !connected && (
                <span className="pointer-events-none absolute bottom-4 rounded bg-foreground/70 px-2 py-1 text-[11px] text-background">画面还没接通，操作仍然有效</span>
              )}
            </>
          ) : (
            frame && (
              <img
                src={`data:${frame.mime};base64,${frame.data}`}
                alt={frame.url ? `浏览器画面：${frame.url}` : '浏览器画面'}
                className="max-h-full max-w-full rounded border bg-white object-contain shadow-sm"
              />
            )
          )}
        </div>
      )}

      <Dialog open={handoverOpen} onOpenChange={setHandoverOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>交还给噜噜</DialogTitle>
          </DialogHeader>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} maxLength={2_000} placeholder="例如：已经登录好了，点下一步继续填表" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setHandoverOpen(false)}>继续操作</Button>
            <Button onClick={() => void handover()} disabled={busy}>
              <RotateCcw className="size-4" /> 交还
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
