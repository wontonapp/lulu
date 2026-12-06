import { ArrowRightToLine, Pause, Play, Radio, SkipBack, SkipForward } from '@/components/icons'
import { useEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatClock } from '@/lib/format'
import type { Marker, WireEvent } from '@/lib/task-view'
import { timelineModel, timeAt, workedUntil } from './timeline-model'
import { cn } from '@/lib/utils'

const MARK_COLOR: Record<Marker['kind'], string> = {
  user: 'bg-foreground',
  step: 'bg-seal',
  tool: 'bg-muted-foreground/50',
  ask: 'bg-warn',
  deliverable: 'bg-ok',
  error: 'bg-destructive',
  done: 'bg-ok',
  takeover: 'bg-info',
}

/**
 * Replay scrubber over event sequence numbers. `cursor === null` is live.
 * Playing walks the markers (user turns, steps, tools) so each tick shows a
 * meaningful change instead of one token.
 */
export function Timeline({
  events,
  markers,
  cursor,
  onCursor,
  live,
}: {
  events: readonly WireEvent[]
  markers: Marker[]
  cursor: number | null
  onCursor: (seq: number | null) => void
  /** The task is still working: the end of the timeline is "now", not just the last step. */
  live: boolean
}) {
  const [playing, setPlaying] = useState(false)
  const model = useMemo(() => timelineModel(events, markers, Date.now()), [events, markers])
  const { windows, endSeq, stops, totalMs } = model
  const lastSeq = endSeq
  const firstSeq = stops[0] ?? events[0]?.seq ?? 0
  const position = cursor ?? lastSeq

  const step = (dir: 1 | -1): void => {
    const next = dir === 1 ? stops.find((s) => s > position) : [...stops].reverse().find((s) => s < position)
    if (next === undefined) return
    onCursor(next >= lastSeq ? null : next)
  }

  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    if (!playing) return
    timer.current = setInterval(() => {
      const next = stops.find((s) => s > (cursorRef.current ?? lastSeq))
      if (next === undefined || next >= lastSeq) {
        onCursor(null)
        setPlaying(false)
      } else onCursor(next)
    }, 700)
    return () => {
      if (timer.current) clearInterval(timer.current)
    }
  }, [playing, stops, lastSeq, onCursor])
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor

  if (lastSeq === 0 || events.length === 0) return null
  const span = Math.max(1, lastSeq - firstSeq)
  const stepIndex = stops.filter((s) => s <= position).length

  return (
    <div className="flex items-center gap-1.5 px-2 py-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7" onClick={() => step(-1)} aria-label="上一步" disabled={position <= firstSeq}>
            <SkipBack />
          </Button>
        </TooltipTrigger>
        <TooltipContent>上一步</TooltipContent>
      </Tooltip>
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label={playing ? '暂停回放' : '从这里回放'}
        onClick={() => {
          if (!playing && cursor === null) onCursor(stops[0] ?? firstSeq)
          setPlaying((p) => !p)
        }}
      >
        {playing ? <Pause /> : <Play />}
      </Button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7" onClick={() => step(1)} aria-label="下一步" disabled={cursor === null}>
            <SkipForward />
          </Button>
        </TooltipTrigger>
        <TooltipContent>下一步</TooltipContent>
      </Tooltip>

      <div className="relative mx-1 flex-1 py-2">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-1.5">
          {markers
            .filter((m) => m.kind !== 'tool' && m.seq >= firstSeq && m.seq <= lastSeq)
            .map((m) => (
              <span
                key={m.seq}
                className={cn('absolute top-0 h-1.5 w-[2px] -translate-x-1/2 rounded-full', MARK_COLOR[m.kind])}
                style={{ left: `${((m.seq - firstSeq) / span) * 100}%` }}
              />
            ))}
        </div>
        <Slider
          min={firstSeq}
          max={lastSeq}
          step={1}
          value={[position]}
          onValueChange={(value) => {
            setPlaying(false)
            const seq = value[0] ?? lastSeq
            onCursor(seq >= lastSeq ? null : seq)
          }}
          aria-label="回放时间轴"
        />
      </div>

      <span className="shrink-0 text-right font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        {formatClock(workedUntil(windows, timeAt(events, position)))} / {formatClock(totalMs)} · {stepIndex}/{stops.length}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant={cursor === null ? 'ghost' : 'secondary'}
            size="sm"
            className={cn('h-7 gap-1.5 px-2 text-xs', cursor === null && live && 'text-seal')}
            onClick={() => {
              setPlaying(false)
              onCursor(null)
            }}
          >
            {live ? <Radio className={cn('size-3.5', cursor === null && 'animate-breathe')} /> : <ArrowRightToLine className="size-3.5" />}
            {live ? '实时' : '最后'}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {live ? (cursor === null ? '正在看实时画面' : '回到实时') : cursor === null ? '这是最后一步' : '跳到最后一步'}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
