import { Check, Copy } from '@/components/icons'
import { useState } from 'react'
import { toast } from 'sonner'

import type { FriendCard } from '@cellar/shared'

import { AgentAvatar } from '@/features/agents/avatar'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/clipboard'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

/** Own card with a link others open to add you. */
export function MyCardDialog({ card, open, onOpenChange }: { card: FriendCard | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [copied, setCopied] = useState(false)
  if (!card) return null
  const link = `${window.location.origin}/add/${card.userId}`
  const copy = async (): Promise<void> => {
    try {
      await copyText(link)
      setCopied(true)
      toast.success('链接复制好了，发给别人就行')
    } catch {
      toast.error('复制不了，手动选一下', { description: link })
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <div className="flex w-full min-w-0 flex-col items-center gap-2 pt-2 text-center">
          <AgentAvatar src={card.image} name={card.name} className="size-16" />
          <DialogTitle className="max-w-full">{card.name}</DialogTitle>
          <p className="-mt-1 text-xs text-muted-foreground">@{card.username}</p>
          <p className="max-w-full text-sm">{card.description}</p>
        </div>
        <Button className="gap-1.5" onClick={() => void copy()}>
          {copied ? <Check /> : <Copy />} {copied ? '复制好了' : '复制名片链接'}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
