import { Download, File, Pencil, FileImage, Plus, Send, Settings, Trash, Upload, Users } from '@/components/icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { StatusLabel } from '@/components/status'
import { BackButton } from '@/components/page-header'
import { LinkStatus } from '@/components/network-status'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentRail } from '@/features/agents/agent-rail'
import { PAGE_AREA } from '@/features/shell/frame'
import {
  useCreateTask,
  useDeleteProject,
  useProject,
  useProjectFiles,
  useProjectMembers,
  useProjectTasks,
  useUpdateProject,
} from '@/features/tasks/queries'
import { api, isApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatBytes, formatDuration, formatRelative } from '@/lib/format'
import { taskTitle, type ProjectFile } from '@/lib/types'
import { useUpdateHold } from '@/lib/use-update-hold'
import { cn } from '@/lib/utils'

import { ProjectIcon, PROJECT_COLORS, PROJECT_ICONS, TONE_DOTS } from './project-icon'

function failToast(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function ProjectSettings({ open, onOpenChange, projectId }: { open: boolean; onOpenChange: (open: boolean) => void; projectId: string }) {
  const projectQuery = useProject(projectId)
  const update = useUpdateProject(projectId)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState('folder')
  const [color, setColor] = useState('seal')

  useEffect(() => {
    const project = projectQuery.data?.project
    if (!project) return
    setName(project.name)
    setDescription(project.description)
    setIcon(project.icon)
    setColor(project.color)
  }, [projectQuery.data, open])

  const submit = async (): Promise<void> => {
    try {
      await update.mutateAsync({ name: name.trim(), description: description.trim(), icon, color })
      onOpenChange(false)
    } catch (failure) {
      failToast(failure)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>项目设置</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
          <Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} maxLength={2000} placeholder="说明" />
          <div className="flex flex-wrap gap-1.5">
            {PROJECT_ICONS.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setIcon(key)}
                className={cn('rounded-lg border p-1', icon === key ? 'border-primary ring-2 ring-primary/15' : 'border-transparent')}
              >
                <ProjectIcon icon={key} color={color} />
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            {PROJECT_COLORS.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setColor(key)}
                className={cn('size-5 rounded-full ring-offset-2 ring-offset-background', TONE_DOTS[key], color === key && 'ring-2 ring-foreground')}
              />
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button onClick={() => void submit()} disabled={update.isPending || name.trim() === ''}>保存</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function FilePreview({ projectId, file, onClose }: { projectId: string; file: ProjectFile | null; onClose: () => void }) {
  const [body, setBody] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const url = file ? `/api/projects/${encodeURIComponent(projectId)}/files/content?path=${encodeURIComponent(file.path)}` : ''
  const picture = file?.name.match(/\.(png|jpe?g|gif|webp|svg|avif)$/i)

  useEffect(() => {
    setBody(null)
    setError(null)
    if (!file || picture) return
    let live = true
    void api<{ kind?: string; text?: string }>(url)
      .then((data) => {
        if (!live) return
        if (typeof data.text === 'string') setBody(data.text)
        else setError('这种文件不支持在页面里预览，点下载查看。')
      })
      .catch((failure: unknown) => {
        if (live) setError(describeError(failure).title)
      })
    return () => {
      live = false
    }
  }, [file, picture, url])

  return (
    <Dialog open={!!file} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-w-3xl flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle className="truncate">{file?.name}</DialogTitle>
        </DialogHeader>
        {file && (
          <div className="min-h-0 flex-1 overflow-auto">
            {picture ? (
              <img src={url} alt={file.name} className="mx-auto max-h-[65vh] object-contain" />
            ) : error ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{error}</p>
            ) : body === null ? (
              <div className="space-y-2 py-3">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ) : (
              <pre className="whitespace-pre-wrap break-words py-2 font-mono text-xs">{body}</pre>
            )}
          </div>
        )}
        {file && (
          <div className="flex shrink-0 justify-end">
            <Button variant="outline" asChild>
              <a href={`${url}&download=1`} download={file.name}>
                <Download /> 下载
              </a>
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function RenameFileDialog({ projectId, file, onClose }: { projectId: string; file: ProjectFile | null; onClose: () => void }) {
  const files = useProjectFiles(projectId)
  const [name, setName] = useState('')
  useEffect(() => {
    setName(file?.name ?? '')
  }, [file])
  const submit = async (): Promise<void> => {
    if (!file || name.trim() === '' || name.trim() === file.name) return
    const slash = file.path.lastIndexOf('/')
    const to = `${slash >= 0 ? file.path.slice(0, slash + 1) : ''}${name.trim()}`
    try {
      await files.rename.mutateAsync({ from: file.path, to })
      toast.success('已重命名')
      onClose()
    } catch (failure) {
      if (isApiError(failure, 'conflict')) toast.error('已有同名文件', { description: '换个名字，或先删掉目标文件。' })
      else failToast(failure)
    }
  }
  return (
    <Dialog open={!!file} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>重命名</DialogTitle>
        </DialogHeader>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && void submit()}
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button onClick={() => void submit()} disabled={files.rename.isPending || name.trim() === ''}>重命名</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function ProjectPage() {
  const { projectId = '' } = useParams()
  const navigate = useNavigate()
  const projectQuery = useProject(projectId || null)
  const tasks = useProjectTasks(projectId || null)
  const files = useProjectFiles(projectId)
  useUpdateHold(files.upload.isPending)
  const members = useProjectMembers(projectId)
  const update = useUpdateProject(projectId)
  const remove = useDeleteProject()
  const createTask = useCreateTask()
  const fileInput = useRef<HTMLInputElement>(null)
  const [settings, setSettings] = useState(false)
  const [requirements, setRequirements] = useState('')
  const [prompt, setPrompt] = useState('')
  const [username, setUsername] = useState('')
  const [newAccess, setNewAccess] = useState<'edit' | 'read'>('edit')
  const [preview, setPreview] = useState<ProjectFile | null>(null)
  const [renaming, setRenaming] = useState<ProjectFile | null>(null)
  const [busy, setBusy] = useState(false)

  const project = projectQuery.data?.project
  const memberList = projectQuery.data?.members ?? []
  const canEdit = !!project && project.role !== 'read'
  const isOwner = project?.role === 'owner'

  useEffect(() => {
    document.title = project ? `${project.name} · 噜噜` : '项目 · 噜噜'
    if (project) setRequirements(project.requirements ?? '')
  }, [project])

  const taskRows = useMemo(() => tasks.data ?? [], [tasks.data])
  const running = taskRows.some((task) => task.status === 'running' || task.status === 'queued')
  const now = Date.now()

  const send = async (): Promise<void> => {
    const text = prompt.trim()
    if (text === '' || !project) return
    setBusy(true)
    try {
      const created = await createTask.mutateAsync({ prompt: text, projectId: project.id })
      setPrompt('')
      navigate(`/t/${created.task.id}`)
    } catch (failure) {
      failToast(failure)
    } finally {
      setBusy(false)
    }
  }

  const upload = async (list: FileList | null): Promise<void> => {
    if (!list?.length) return
    try {
      await files.upload.mutateAsync(Array.from(list))
      toast.success('资料已上传')
    } catch (failure) {
      failToast(failure)
    }
  }

  const saveRequirements = async (): Promise<void> => {
    try {
      await update.mutateAsync({ requirements })
      toast.success('要求已保存，之后的新任务都会带上')
    } catch (failure) {
      failToast(failure)
    }
  }

  const addMember = async (): Promise<void> => {
    if (username.trim() === '') return
    try {
      await members.add.mutateAsync({ username: username.trim().toLowerCase(), access: newAccess })
      setUsername('')
      toast.success('已加入项目')
    } catch (failure) {
      failToast(failure)
    }
  }

  const deleteProject = async (): Promise<void> => {
    if (!project || !window.confirm(`删除项目“${project.name}”？项目里的任务会保留。`)) return
    try {
      await remove.mutateAsync(project.id)
      navigate('/')
    } catch (failure) {
      failToast(failure)
    }
  }

  if (projectQuery.isPending) {
    return (
      <div className="space-y-4 px-6 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-6">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    )
  }

  if (projectQuery.isError || !project) {
    return <ErrorState className="pt-[calc(var(--safe-top)+2.5rem)]" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />
  }

  const body = (
    <div className="mx-auto w-full max-w-5xl min-w-0 space-y-4 overflow-x-hidden px-4 pt-[calc(env(safe-area-inset-top)+1.25rem)] pb-16">
      <header className="flex items-start gap-3">
        <BackButton className="mt-1" />
        <ProjectIcon icon={project.icon} color={project.color} className="size-12 rounded-xl [&_svg]:size-6" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-xl font-semibold">{project.name}</h1>
            <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">
              {project.role === 'owner' ? '创建者' : project.role === 'read' ? '仅查看成员' : '可编辑'}
            </span>
          </div>
          {project.description && <p className="mt-0.5 text-sm text-muted-foreground">{project.description}</p>}
          <p className="mt-1 text-[11px] text-muted-foreground">
            {project.owner ? `创建者 ${project.owner.displayName || project.owner.username} · ` : ''}
            {memberList.length} 位成员 · {taskRows.length} 个任务
          </p>
        </div>
        {canEdit && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={() => setSettings(true)} aria-label="项目设置">
                <Settings />
              </Button>
            </TooltipTrigger>
            <TooltipContent>项目设置</TooltipContent>
          </Tooltip>
        )}
        {isOwner && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={() => void deleteProject()} aria-label="删除项目">
                <Trash />
              </Button>
            </TooltipTrigger>
            <TooltipContent>删除项目</TooltipContent>
          </Tooltip>
        )}
        {/* Its 44px tap target, centred on the 36px buttons beside it. */}
        <LinkStatus className="-my-1 md:my-0" />
      </header>

      <Card className="min-w-0 gap-4 py-4">
        <CardHeader className="px-4">
          <CardTitle className="text-sm">在项目里新建任务</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 px-4">
          <Textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            rows={3}
            placeholder="说清楚要做什么；项目要求和资料会自动带上"
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void send()
            }}
          />
          <div className="flex justify-end">
            <Button onClick={() => void send()} disabled={busy || prompt.trim() === ''}>
              <Send /> 建任务
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="min-w-0 gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="flex items-center gap-2 text-sm"><File className="size-4" /> 项目资料</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 px-4">
            {canEdit && (
              <>
                <input ref={fileInput} type="file" multiple hidden onChange={(event) => { void upload(event.target.files); event.target.value = '' }} />
                <Button variant="outline" size="sm" className="w-full" onClick={() => fileInput.current?.click()} disabled={files.upload.isPending}>
                  <Upload /> 上传资料
                </Button>
              </>
            )}
            {files.list.isPending && <Skeleton className="h-16 w-full" />}
            {files.list.isError && <ErrorState error={files.list.error} onRetry={() => void files.list.refetch()} compact />}
            {files.list.isSuccess && (files.list.data ?? []).length === 0 && (
              <p className="py-3 text-sm text-muted-foreground">还没有资料。</p>
            )}
            <div className="divide-y rounded-md border">
              {(files.list.data ?? []).map((file) => (
                <div key={file.path} className="flex items-center gap-2 px-2.5 py-2 text-sm" data-kubai-trigger>
                  {file.name.match(/\.(png|jpe?g|gif|webp|svg|avif)$/i) ? <FileImage className="size-4 text-muted-foreground" /> : <File className="size-4 text-muted-foreground" />}
                  <button type="button" className="min-w-0 flex-1 truncate py-1.5 text-left hover:underline" onClick={() => setPreview(file)}>
                    {file.name}
                  </button>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{formatBytes(file.size)}</span>
                  <Button variant="ghost" size="icon" className="size-9 md:size-7" asChild aria-label="下载">
                    <a href={`/api/projects/${encodeURIComponent(projectId)}/files/content?path=${encodeURIComponent(file.path)}&download=1`} download={file.name}>
                      <Download />
                    </a>
                  </Button>
                  {canEdit && (
                    <Button variant="ghost" size="icon" className="size-9 text-muted-foreground md:size-7" onClick={() => setRenaming(file)} aria-label="重命名">
                      <Pencil />
                    </Button>
                  )}
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 text-muted-foreground md:size-7"
                      onClick={() => files.remove.mutate(file.path, { onError: failToast })}
                      aria-label="删除"
                    >
                      <Trash />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0 gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">项目要求</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 px-4">
            <Textarea value={requirements} onChange={(event) => setRequirements(event.target.value)} rows={6} maxLength={8000} disabled={!canEdit} placeholder="比如：输出用中文，表格用 Excel" />
            {canEdit && (
              <Button size="sm" variant="outline" className="w-full" onClick={() => void saveRequirements()} disabled={update.isPending}>
                保存要求
              </Button>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="flex items-center gap-2 text-sm"><Users className="size-4" /> 成员</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 px-4">
            {canEdit && (
              <div className="flex gap-1.5">
                <Input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="对方的用户名" className="h-8" onKeyDown={(event) => event.key === 'Enter' && void addMember()} />
                <Select value={newAccess} onValueChange={(value) => setNewAccess(value as 'edit' | 'read')}>
                  <SelectTrigger size="sm" className="w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="edit">可编辑</SelectItem>
                    <SelectItem value="read">仅查看</SelectItem>
                  </SelectContent>
                </Select>
                <Button size="icon" className="size-8" onClick={() => void addMember()} aria-label="加入成员">
                  <Plus />
                </Button>
              </div>
            )}
            <div className="divide-y rounded-md border">
              {memberList.map((member) => (
                <div key={member.id} className="flex items-center gap-2 px-2.5 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{member.displayName || member.username}</span>
                  {member.access === 'owner' ? (
                    <span className="text-[11px] text-muted-foreground">创建者</span>
                  ) : canEdit ? (
                    <>
                      <Select value={member.access} onValueChange={(value) => members.change.mutate({ userId: member.id, access: value as 'edit' | 'read' }, { onError: failToast })}>
                        <SelectTrigger size="sm" className="h-9 w-24 text-xs md:h-7 md:w-22"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="edit">可编辑</SelectItem>
                          <SelectItem value="read">仅查看</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button variant="ghost" size="icon" className="size-9 text-muted-foreground md:size-7" onClick={() => members.remove.mutate(member.id, { onError: failToast })} aria-label="移除">
                        <Trash />
                      </Button>
                    </>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">{member.access === 'read' ? '仅查看' : '可编辑'}</span>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0 gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">项目任务</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 px-4">
            {tasks.isPending && <Skeleton className="h-16 w-full" />}
            {tasks.isError && <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} compact />}
            {tasks.isSuccess && taskRows.length === 0 && <p className="py-3 text-sm text-muted-foreground">还没有任务。</p>}
            {taskRows.map((task) => (
              <Link key={task.id} to={`/t/${task.id}`} className="block rounded-md px-2 py-2 hover:bg-muted">
                <div className="flex items-center gap-2">
                  <StatusLabel status={task.status} errorCategory={typeof task.error === 'object' ? task.error?.category : null} />
                  <span className="min-w-0 flex-1 truncate text-sm">{taskTitle(task)}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {formatDuration((task.finishedAt ? Date.parse(task.finishedAt) : now) - Date.parse(task.createdAt))}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-4 text-[11px] text-muted-foreground">
                  <span>{typeof task.owner === 'string' ? task.owner : task.owner?.username ?? '?'}</span>
                  <span>·</span>
                  <span>{formatRelative(task.finishedAt ?? task.createdAt)}</span>
                  {(task.deliverables ?? []).map((item) => (
                    <span key={item.id} className="rounded border px-1.5 py-0.5">
                      {item.name}
                    </span>
                  ))}
                </div>
              </Link>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  )

  return (
    <div className="flex h-dvh">
      <aside className="hidden w-64 shrink-0 border-r md:block">
        <AgentRail />
      </aside>
      <div {...PAGE_AREA} className="relative flex min-w-0 flex-1">
        <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto bg-background">
          {running && <div className="h-0.5 w-full animate-pulse bg-seal" />}
          {body}
        </main>
      </div>
      <ProjectSettings open={settings} onOpenChange={setSettings} projectId={project.id} />
      <FilePreview projectId={project.id} file={preview} onClose={() => setPreview(null)} />
      <RenameFileDialog projectId={project.id} file={renaming} onClose={() => setRenaming(null)} />
    </div>
  )
}
