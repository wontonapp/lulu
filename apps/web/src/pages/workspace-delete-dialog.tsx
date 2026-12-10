import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

/** What a delete removes, spelled out before it happens. */
export function WorkspaceDeleteDialog({
  open,
  onOpenChange,
  turns,
  attachments,
  deliverables,
  deleting,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  turns: number
  attachments: number
  deliverables: number
  deleting: boolean
  onConfirm: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除这次对话？</AlertDialogTitle>
          <AlertDialogDescription>会从列表、搜索、文件和链接里一起删掉，删完不能恢复。</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>整段对话（{turns} 轮）和噜噜做的所有回答</li>
          {(attachments > 0 || deliverables > 0) && (
            <li>
              上传的 {attachments} 个附件、{deliverables} 个文件
            </li>
          )}
          <li>分享链接和网页预览链接会立即失效</li>
          <li>项目里另外存的副本不受影响</li>
          <li>从这次对话建的定时会保留，但不再带这次对话的附件</li>
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive/60" disabled={deleting} onClick={onConfirm}>
            {deleting ? '正在删除…' : '删除'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
