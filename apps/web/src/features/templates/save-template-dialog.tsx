import { BookmarkPlus } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { describeError } from '@/lib/errors'

import { useSaveTaskTemplate } from './data'

export function SaveTemplateDialog({
  open,
  onOpenChange,
  taskId,
  defaultTitle,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  taskId: string
  defaultTitle: string
}) {
  const save = useSaveTaskTemplate()
  const [title, setTitle] = useState(defaultTitle)
  const [description, setDescription] = useState('')
  const [isPublic, setIsPublic] = useState(false)

  const submit = async (): Promise<void> => {
    try {
      await save.mutateAsync({ taskId, title: title.trim() || defaultTitle, description: description.trim(), public: isPublic })
      toast.success('已存为模板')
      onOpenChange(false)
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="[--dialog-title-pl:0px]">
          <DialogTitle className="flex items-center gap-2">
            <BookmarkPlus className="size-4" /> 存为模板
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="template-title">名称</Label>
            <Input id="template-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="template-desc">说明（可选）</Label>
            <Input id="template-desc" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={200} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isPublic} onChange={(event) => setIsPublic(event.target.checked)} />
            全员可见
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={save.isPending}>
            {save.isPending && <Spinner />} 保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
