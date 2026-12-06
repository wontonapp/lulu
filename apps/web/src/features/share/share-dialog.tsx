import { useMutation } from '@tanstack/react-query'
import { Link } from '@/components/icons'
import { useState } from 'react'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { ShareLink } from './share-link'

export function ShareDialog({ taskId, owner, menu = true }: { taskId: string; owner?: boolean; menu?: boolean }) {
  const [open, setOpen] = useState(false)
  const create = useMutation({
    mutationFn: () => api<{ token: string; url?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/share`, { method: 'POST', body: {} }),
  })
  const revoke = useMutation({
    mutationFn: (all?: boolean) => api<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/share${all ? '?all=1' : ''}`, { method: 'DELETE' }),
    onSuccess: () => {
      create.reset()
      setOpen(false)
      toast.success('已取消分享')
    },
    onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
  })
  const link = create.data ? `${window.location.origin}/share/${create.data.token}` : ''

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next && !create.data && !create.isPending) create.mutate()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className={menu ? 'h-12 w-full justify-start gap-3 rounded-md px-3 text-sm font-normal' : 'h-8 gap-1.5 max-sm:px-2'} aria-label="分享">
          <Link className={menu ? 'size-6' : undefined} />
          <span className={menu ? undefined : 'max-sm:hidden'}>分享</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>分享给同事</DialogTitle>
          <DialogDescription>同事登录后能只读查看对话和交付物。</DialogDescription>
        </DialogHeader>
        {create.isPending && (
          <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <Spinner /> 正在生成链接…
          </div>
        )}
        {create.isError && <ErrorState error={create.error} onRetry={() => create.mutate()} compact />}
        {create.data && (
          <ShareLink
            link={link}
            className="space-y-3"
            revokeLabel="取消我的链接"
            revokePending={revoke.isPending}
            pendingIcon
            onRevoke={() => revoke.mutate(false)}
            extra={
              owner && (
                <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={revoke.isPending} onClick={() => revoke.mutate(true)}>
                  全部取消
                </Button>
              )
            }
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
