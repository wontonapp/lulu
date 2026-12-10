import { useEffect } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { describeError } from '@/lib/errors'
import { ShareLink } from '@/features/share/share-link'

import { shareLink, usePage, usePageActions } from './data'

/** A page link follows the newest version until revoked from here or the library. */
export function PageShareDialog({ pageId, open, onOpenChange }: { pageId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const page = usePage(pageId)
  const actions = usePageActions(pageId)
  const token = page.data?.shareToken ?? null
  const hadShare = page.data?.hadShare ?? true
  const link = token ? shareLink(token) : ''

  // Opening the dialog is the request: no extra click before a link exists.
  useEffect(() => {
    if (open && page.data && !token && !hadShare && !actions.share.isPending && !actions.revoke.isPending) actions.share.mutate(undefined, { onError: fail })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, page.data, token, hadShare])

  const fail = (failure: unknown): void => {
    const copy = describeError(failure)
    toast.error(copy.title, { description: copy.hint })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:max-w-md">
        <DialogHeader className="text-left [--dialog-title-pl:0px]">
          <DialogTitle>分享「{page.data?.title ?? '网页'}」</DialogTitle>
        </DialogHeader>
        {link ? (
          <ShareLink
            link={link}
            className="space-y-2"
            revokeLabel="关闭分享"
            revokePending={actions.revoke.isPending}
            onRevoke={() => token && actions.revoke.mutate(token, { onError: fail })}
          />
        ) : actions.share.isPending ? (
          <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <Spinner /> 正在生成链接…
          </div>
        ) : (
          <Button onClick={() => actions.share.mutate(undefined, { onError: fail })}>创建分享链接</Button>
        )}
      </DialogContent>
    </Dialog>
  )
}
