import '@xterm/xterm/css/xterm.css'

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { SquareTerminal } from '@/components/icons'
import { useEffect, useRef } from 'react'

import { useNow } from '@/hooks/use-now'
import { formatDuration } from '@/lib/format'
import type { TermLine, ToolView } from '@/lib/task-view'

const THEME = {
  background: '#171513',
  foreground: '#e9e4da',
  cursor: '#171513',
  selectionBackground: '#e0573a55',
  black: '#2a2622',
  red: '#f07a5f',
  green: '#7fc8a0',
  yellow: '#e8bf6a',
  blue: '#7aa7e0',
  magenta: '#d49ad8',
  cyan: '#7fc8c8',
  white: '#e9e4da',
  brightBlack: '#6f675d',
}

function render(line: TermLine, first: boolean): string {
  switch (line.stream) {
    case 'cmd':
      return `${first ? '' : '\r\n'}\x1b[1;38;2;232;110;80m${line.text}\x1b[0m\r\n`
    case 'stderr':
      return `\x1b[38;2;240;122;95m${line.text}\x1b[0m`
    case 'exit':
      return `\r\n\x1b[33m${line.text}\x1b[0m\r\n`
    default:
      return line.text
  }
}

/** A command with no output for a while looks hung; say it is still going and for how long. */
function RunningBadge({ tool, live }: { tool: ToolView; live: boolean }) {
  const now = useNow(live, 1000)
  const started = Date.parse(tool.ts)
  return (
    <div className="pointer-events-none absolute right-3 bottom-2 flex items-center gap-1.5 rounded-full bg-[#2a2622]/90 px-2.5 py-1 text-[11px] text-[#e9e4da]">
      <span className="size-1.5 animate-breathe rounded-full bg-seal" />
      命令运行中{live && Number.isFinite(started) && now > started ? ` · ${formatDuration(now - started)}` : ''}
    </div>
  )
}

/** Read-only xterm fed from terminal.output; rewrites itself when the timeline rewinds. */
export function TerminalView({ lines, running, live }: { lines: TermLine[]; running: ToolView | null; live: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const written = useRef<{ count: number; first: TermLine | undefined }>({ count: 0, first: undefined })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      cursorStyle: 'bar',
      fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
      fontSize: 12.5,
      lineHeight: 1.35,
      scrollback: 8000,
      theme: THEME,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term
    written.current = { count: 0, first: undefined }
    const observer = new ResizeObserver(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        try {
          fit.fit()
        } catch {
          // fit throws while the panel is collapsed to zero; next resize fixes it
        }
      }
    })
    observer.observe(host)
    return () => {
      observer.disconnect()
      term.dispose()
      termRef.current = null
    }
  }, [])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const state = written.current
    let chunk = ''
    if (lines.length < state.count || lines[0] !== state.first) {
      // RIS goes through the write queue: term.reset() runs at once and earlier
      // writes still queued would land after it, so a fast rewind showed both.
      chunk = '\x1bc'
      state.count = 0
    }
    for (let i = state.count; i < lines.length; i += 1) chunk += render(lines[i]!, i === 0)
    if (chunk) term.write(chunk)
    state.count = lines.length
    state.first = lines[0]
  }, [lines])

  return (
    <div className="relative h-full min-h-0 overflow-hidden bg-[#171513] p-2 pr-0">
      <div ref={hostRef} className="h-full w-full overflow-hidden" />
      {running && <RunningBadge tool={running} live={live} />}
      {lines.length === 0 && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="flex flex-col items-center gap-2 text-center text-[13px] text-[#a39a8e]">
            <SquareTerminal className="size-5" />
            终端还没有输出
          </div>
        </div>
      )}
    </div>
  )
}
