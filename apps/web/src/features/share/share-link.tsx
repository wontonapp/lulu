import { Check, Copy, LinkOff } from '@/components/icons'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { copyText } from '@/lib/clipboard'

/** Copyable link plus its revoke action; shared by page and task share dialogs. */
export function ShareLink({
  link,
  revokeLabel,
  revokePending,
  onRevoke,
  pendingIcon = false,
  extra,
  className,
}: {
  link: string
  revokeLabel: string
  revokePending: boolean
  onRevoke: () => void
  pendingIcon?: boolean
  extra?: ReactNode
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <div className={className}>
      <div className="flex gap-2">
        <Input readOnly value={link} className="font-mono text-xs" onFocus={(event) => event.currentTarget.select()} />
        <Button
          size="icon"
          variant="outline"
          aria-label="复制链接"
          onClick={() => {
            void copyText(link).then(
              () => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              },
              () => toast.error('复制失败，请手动选中复制'),
            )
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      <span className="flex items-center gap-1">
        <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={revokePending} onClick={onRevoke}>
          {pendingIcon && revokePending ? <Spinner /> : <LinkOff />} {revokeLabel}
        </Button>
        {extra}
      </span>
    </div>
  )
}
