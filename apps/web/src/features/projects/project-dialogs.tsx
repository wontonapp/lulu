import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useCreateProject } from '@/features/tasks/queries'
import { describeError } from '@/lib/errors'
import { cn } from '@/lib/utils'

import { PROJECT_COLORS, PROJECT_ICONS, ProjectIcon, TONE_DOTS } from './project-icon'

const ICON_NAME: Record<string, string> = { folder: '文件夹', briefcase: '公文包', flask: '烧瓶', pen: '笔', megaphone: '喇叭', code: '代码', chart: '图表', book: '书', rocket: '火箭', star: '星标' }
const COLOR_NAME: Record<string, string> = { seal: '朱红', blue: '蓝色', green: '绿色', amber: '琥珀色', rose: '玫红', violet: '紫色', slate: '灰色' }

export function NewProjectDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: (id: string) => void
}) {
  const create = useCreateProject()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState('folder')
  const [color, setColor] = useState<string>('seal')

  const submit = async (): Promise<void> => {
    if (name.trim() === '') return
    try {
      const created = await create.mutateAsync({ name: name.trim(), description: description.trim(), icon, color })
      onOpenChange(false)
      setName('')
      setDescription('')
      onCreated?.(created.project.id)
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>新建项目</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <Input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="项目名，比如：Q4 市场调研" maxLength={80} />
          <Textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="一句话说明这个项目要做什么（可选）"
            rows={2}
            maxLength={2000}
          />
          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">图标</p>
            <div className="flex flex-wrap gap-1.5">
              {PROJECT_ICONS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setIcon(key)}
                  className={cn('rounded-lg border p-1', icon === key ? 'border-primary ring-2 ring-primary/15' : 'border-transparent')}
                  aria-label={ICON_NAME[key] ?? key}
                >
                  <ProjectIcon icon={key} color={color} />
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">颜色</p>
            <div className="flex gap-2">
              {PROJECT_COLORS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setColor(key)}
                  className={cn('size-5 rounded-full ring-offset-2 ring-offset-background', TONE_DOTS[key], color === key && 'ring-2 ring-foreground')}
                  aria-label={COLOR_NAME[key] ?? key}
                />
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={create.isPending || name.trim() === ''}>
            创建
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
