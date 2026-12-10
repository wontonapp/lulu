import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

const TONES: Record<string, string> = {
  ok: 'bg-ok/12 text-ok',
  warn: 'bg-warn/15 text-warn',
  danger: 'bg-destructive/10 text-destructive',
  info: 'bg-info/12 text-info',
  seal: 'bg-seal/12 text-seal',
  muted: 'bg-muted text-muted-foreground',
}

export function Tag({ children, tone = 'muted', className }: { children: ReactNode; tone?: string; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-[3px] text-[11px] leading-none whitespace-nowrap', TONES[tone], className)}>
      {children}
    </span>
  )
}

export function Dot({ tone = 'muted', className }: { tone?: string; className?: string }) {
  const colors: Record<string, string> = {
    ok: 'bg-ok',
    warn: 'bg-warn',
    danger: 'bg-destructive',
    seal: 'bg-seal animate-breathe',
    muted: 'bg-muted-foreground/40',
  }
  return <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-full', colors[tone], className)} />
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('font-mono tabular-nums', className)}>{children}</span>
}

/** One-line failure strip inside a section whose other data still shows. */
export function PartialStrip({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-warn/40 bg-warn/5 px-3 py-2 text-xs text-warn">
      <span>{text}</span>
      {onRetry && (
        <button type="button" className="shrink-0 underline" onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  )
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 className="text-sm font-medium">{children}</h2>
      {action}
    </div>
  )
}
