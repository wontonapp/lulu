import { Shield } from '@/components/icons'

/** The one mark a user cannot type into a name: the role comes from the server. */
export function RoleBadge({ role }: { role?: string }) {
  if (role !== 'admin') return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-muted px-1.5 py-px text-[10px] leading-4 font-medium text-foreground/80">
      <Shield className="size-2.5" aria-hidden />
      管理员
    </span>
  )
}
