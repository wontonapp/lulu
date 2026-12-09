import { useMutation } from '@tanstack/react-query'
import { ShareLine } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { ShareLink } from './share-link'

export function ShareDialog({ taskId, owner, menu = true, trigger = true, dialog = true, open: controlled, onOpenChange }: { taskId: string; owner?: boolean; menu?: boolean; trigger?: boolean; dialog?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [inner, setInner] = useState(false)
  const open = controlled ?? inner
  const create = useMutation({
    mutationFn: () => api<{ token: string; url?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/share`, { method: 'POST', body: {} }),
  })
  const revoke = useMutation({
    mutationFn: (all?: boolean) => api<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/share${all ? '?all=1' : ''}`, { method: 'DELETE' }),
    onSuccess: () => {
      create.reset()
      setOpen(false)
      toast.success('已关闭分享')
    },
    onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
  })
  const link = create.data ? `${window.location.origin}/share/${create.data.token}` : ''

  const setOpen = (next: boolean): void => {
    if (onOpenChange) onOpenChange(next)
    else setInner(next)
  }

  // The trigger and the dialog can be mounted apart (a closing sheet must not
  // take the link request with it), so the dialog side asks for the token.
  const wasOpen = useRef(false)
  useEffect(() => {
    const opening = dialog && open && !wasOpen.current
    wasOpen.current = open
    if (!opening || create.data || create.isPending) return
    create.mutate()
  }, [dialog, open, create])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && (
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" className={menu ? 'h-12 w-full justify-start gap-3 rounded-md px-3 text-sm font-normal' : 'h-8 gap-1.5 max-sm:px-2'} aria-label="分享">
            <ShareLine className={menu ? 'size-6' : undefined} />
            <span className={menu ? undefined : 'max-sm:hidden'}>分享</span>
          </Button>
        </DialogTrigger>
      )}
      {dialog && (
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>分享给别人</DialogTitle>
            <DialogDescription>对方登录后能仅查看对话和文件。</DialogDescription>
          </DialogHeader>
          {create.isError && <ErrorState error={create.error} onRetry={() => create.mutate()} compact />}
          {create.data && (
            <ShareLink
              link={link}
              className="space-y-3"
              revokeLabel="关闭分享"
              revokePending={revoke.isPending}
              pendingIcon
              onRevoke={() => revoke.mutate(false)}
              extra={
                owner && (
                  <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={revoke.isPending} onClick={() => revoke.mutate(true)}>
                    关闭全部分享
                  </Button>
                )
              }
            />
          )}
        </DialogContent>
      )}
    </Dialog>
  )
}
