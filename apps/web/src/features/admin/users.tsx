import { useMutation, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Link, MoreHorizontal, Pencil } from '@/components/icons'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { ErrorState } from '@/components/error-state'
import { RoleBadge } from '@/components/role-badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { copyText } from '@/lib/clipboard'
import { describeError } from '@/lib/errors'
import { formatBytes, formatRelative } from '@/lib/format'

import { useAdminUsers, useStorageUsage, type AdminUser } from './data'

const GB = 1024 ** 3

function useAdminMutation<T>(fn: (input: T) => Promise<unknown>, done: string, onDone?: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast.success(done)
      void client.invalidateQueries({ queryKey: ['admin'] })
      onDone?.()
    },
    onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
  })
}

function NumberField({ id, label, value, onChange, step = 1 }: { id: string; label: string; value: string; onChange: (v: string) => void; step?: number }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" min={0} step={step} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

function EditUserDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const [role, setRole] = useState('member')
  const [disabled, setDisabled] = useState(false)
  const [concurrent, setConcurrent] = useState('')
  const [storage, setStorage] = useState('')
  const [cpu, setCpu] = useState('')
  const [memory, setMemory] = useState('')
  useEffect(() => {
    if (!user) return
    setRole(user.role)
    setDisabled(!!user.disabled)
    setConcurrent(String(user.quota?.maxConcurrentTasks ?? ''))
    setStorage(user.quota?.maxStorageBytes ? String(Math.round(user.quota.maxStorageBytes / GB)) : '')
    setCpu(String(user.quota?.maxCpu ?? ''))
    setMemory(String(user.quota?.maxMemoryMb ?? ''))
  }, [user])
  const save = useAdminMutation(
    () => {
      const quota: Record<string, number> = {}
      if (concurrent) quota.maxConcurrentTasks = Number(concurrent)
      if (storage) quota.maxStorageBytes = Number(storage) * GB
      if (cpu) quota.maxCpu = Number(cpu)
      if (memory) quota.maxMemoryMb = Number(memory)
      return api(`/api/admin/users/${encodeURIComponent(user?.id ?? '')}`, { method: 'PATCH', body: { role, disabled, quota } })
    },
    '已保存',
    onClose,
  )
  return (
    <Dialog open={!!user} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{user?.displayName || user?.username}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>角色</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">成员</SelectItem>
                <SelectItem value="admin">管理员</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end justify-between gap-2 rounded-md border px-3 py-2">
            <Label htmlFor="disabled" className="text-sm">停用</Label>
            <Switch id="disabled" checked={disabled} onCheckedChange={setDisabled} />
          </div>
          <NumberField id="q-c" label="同时运行任务" value={concurrent} onChange={setConcurrent} />
          <NumberField id="q-s" label="存储（GB）" value={storage} onChange={setStorage} />
          <NumberField id="q-cpu" label="单任务 CPU（核）" value={cpu} onChange={setCpu} step={0.5} />
          <NumberField id="q-mem" label="单任务内存（MB）" value={memory} onChange={setMemory} step={256} />
        </div>
        {disabled && !user?.disabled && <p className="text-xs text-warn">停用后这个人会立刻被登出，定时也暂停；恢复后重新排上。</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => save.mutate(undefined)} disabled={save.isPending}>
            {save.isPending && <Spinner />} 保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PasswordDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const [password, setPassword] = useState('')
  useEffect(() => setPassword(''), [user])
  const reset = useAdminMutation(
    () => api(`/api/admin/users/${encodeURIComponent(user?.id ?? '')}/password`, { method: 'POST', body: { password } }),
    '密码已重置',
    onClose,
  )
  return (
    <Dialog open={!!user} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>重置 {user?.username} 的密码</DialogTitle>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="new-password">新密码</Label>
          <Input id="new-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <DialogFooter>
          <Button onClick={() => reset.mutate(undefined)} disabled={reset.isPending || password.length < 8}>
            {reset.isPending && <Spinner />} 重置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
function ResetLinkDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const [link, setLink] = useState('')
  useEffect(() => setLink(''), [user])
  const create = useMutation({
    mutationFn: () => api<{ resetUrl: string }>(`/api/admin/users/${encodeURIComponent(user?.id ?? '')}/reset-link`, { method: 'POST' }),
    onSuccess: (data) => setLink(`${window.location.origin}${data.resetUrl}`),
    onError: (error) => toast.error(describeError(error).title, { description: describeError(error).hint }),
  })
  return (
    <Dialog open={!!user} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>给 {user?.username} 生成重置链接</DialogTitle>
        </DialogHeader>
        {link ? (
          <div className="space-y-3">
            <p className="text-center text-sm text-muted-foreground sm:text-left">发给对方，1 小时内只能用一次。</p>
            <p className="break-all rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">{link}</p>
            <Button className="w-full" onClick={() =>
              void copyText(link)
                .then(() => toast.success('已复制'))
                .catch(() => toast.error('复制不了，手动选一下'))
            }>
              <Link /> 复制链接
            </Button>
          </div>
        ) : (
          <p className="text-center text-sm text-muted-foreground sm:text-left">生成一次性链接，对方自己设新密码。</p>
        )}
        <DialogFooter>
          {link ? (
            <Button variant="ghost" className="w-full text-muted-foreground" onClick={() => create.mutate()}>再生成一条</Button>
          ) : (
            <Button onClick={() => create.mutate()} disabled={create.isPending}>
              {create.isPending && <Spinner />} 生成
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ProfileDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  useEffect(() => {
    setUsername(user?.username ?? '')
    setDisplayName(user?.displayName ?? '')
  }, [user])
  const save = useAdminMutation(
    () => api(`/api/admin/users/${encodeURIComponent(user?.id ?? '')}/profile`, { method: 'PATCH', body: { username, displayName } }),
    '资料已改',
    onClose,
  )
  const doSave = (): void => {
    const nextUser = username.trim()
    const nextDisplay = displayName.trim()
    if (!nextUser || !nextDisplay) return
    if ((nextUser !== user?.username && isReservedName(nextUser)) || (nextDisplay !== user?.displayName && isReservedName(nextDisplay))) {
      toast.error(RESERVED_NAME_HINT)
      return
    }
    save.mutate(undefined)
  }
  return (
    <Dialog open={!!user} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>改 {user?.username} 的资料</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="edit-username">登录用户名</Label><Input id="edit-username" value={username} onChange={(event) => setUsername(event.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="edit-display">昵称</Label><Input id="edit-display" value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button onClick={doSave} disabled={save.isPending || !username.trim() || !displayName.trim()}>{save.isPending && <Spinner />} 保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function roleText(user: AdminUser): string {
  return user.anonymous ? '游客' : user.role === 'admin' ? '管理员' : '成员'
}

export function UsersSection() {
  const users = useAdminUsers()
  const usage = useStorageUsage()
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [resetting, setResetting] = useState<AdminUser | null>(null)
  const [linking, setLinking] = useState<AdminUser | null>(null)
  const [profiling, setProfiling] = useState<AdminUser | null>(null)

  if (users.isPending) return <Skeleton className="h-64" />
  if (users.isError) return <ErrorState error={users.error} onRetry={() => void users.refetch()} />
  const usageOf = (id: string) => usage.data?.find((u) => u.userId === id)

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{users.data.length} 个用户</span>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>用户</TableHead>
              <TableHead className="hidden md:table-cell">角色</TableHead>
              <TableHead className="text-right">后台并发</TableHead>
              <TableHead className="hidden text-right md:table-cell">单任务资源</TableHead>
              <TableHead className="w-36 md:w-48 md:pl-8">存储</TableHead>
              <TableHead className="hidden md:table-cell">加入</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.data.map((user) => {
              const u = usageOf(user.id)
              const bytes = u?.bytes ?? user.usage?.bytes
              const quota = u?.quotaBytes ?? user.quota?.maxStorageBytes ?? 0
              return (
                <TableRow key={user.id} className={user.disabled ? 'opacity-55' : undefined}>
                  <TableCell>
                    <div className="text-sm font-medium">{user.displayName || user.username}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">
                      {user.username}
                      {user.disabled ? ' · 已停用' : ''}
                      {user.role === 'admin' ? <span className="font-sans md:hidden"> · <RoleBadge role="admin" /></span> : <span className="font-sans md:hidden"> · {roleText(user)}</span>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-xs md:table-cell">{user.role === 'admin' ? <RoleBadge role="admin" /> : roleText(user)}</TableCell>
                  <TableCell className="text-right font-mono text-xs">
                    {user.usage?.runningTasks !== undefined ? `${user.usage.runningTasks} / ` : ''}
                    {user.quota?.maxConcurrentTasks ?? '—'}
                  </TableCell>
                  <TableCell className="hidden text-right font-mono text-xs md:table-cell">
                    {user.quota?.maxCpu ?? '—'} 核 · {user.quota?.maxMemoryMb ? formatBytes(user.quota.maxMemoryMb * 1024 * 1024) : '—'}
                  </TableCell>
                  <TableCell className="md:pl-8">
                    {bytes !== undefined ? (
                      <div className="space-y-1">
                        <div className="font-mono text-[11px]">
                          {formatBytes(bytes)} / {quota ? formatBytes(quota) : '不限'}
                        </div>
                        <Progress value={quota ? Math.min(100, (bytes / quota) * 100) : 0} className="h-1" />
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">{usage.isError ? describeError(usage.error).title : '—'}</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{formatRelative(user.createdAt)}</TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="size-7" aria-label="操作">
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setProfiling(user)}>
                    <Pencil /> 改资料
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setEditing(user)}>
                          <Pencil /> 角色与配额
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setResetting(user)}>
                          <KeyRound /> 重置密码
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setLinking(user)}>
                          <Link /> 生成重置链接
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      <EditUserDialog user={editing} onClose={() => setEditing(null)} />
      <PasswordDialog user={resetting} onClose={() => setResetting(null)} />
      <ResetLinkDialog user={linking} onClose={() => setLinking(null)} />
    </div>
  )
}
