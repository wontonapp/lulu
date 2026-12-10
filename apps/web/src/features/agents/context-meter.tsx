/** `12k` style; 1k = 1024 so a 131072 window reads as the 128k it is sold as. */
export function tokensText(count: number): string {
  return count < 1024 ? String(count) : `${Math.round(count / 1024)}k`
}

/** How full the model's window is. No figure, no row: an unknown is not shown as zero. */
export function ContextMeter({ context }: { context: { used: number; window: number } | null }) {
  if (!context || context.used <= 0 || context.window <= 0) return null
  const share = Math.min(1, context.used / context.window)
  const percent = Math.max(1, Math.round(share * 100))
  return (
    <div className="mx-1 mb-1 flex items-center gap-2 px-2 py-1.5 text-[11px] text-muted-foreground tabular-nums">
      <span className="shrink-0">上下文 {percent}%</span>
      <span
        role="meter"
        aria-label="上下文占用"
        aria-valuemin={0}
        aria-valuemax={context.window}
        aria-valuenow={Math.min(context.used, context.window)}
        className="block h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/[0.08]"
      >
        <span className="block h-full rounded-full bg-muted-foreground/60" style={{ width: `${share * 100}%` }} />
      </span>
      <span className="shrink-0">{tokensText(context.used)} / {tokensText(context.window)}</span>
    </div>
  )
}
