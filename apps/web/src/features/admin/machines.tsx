import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MoreHorizontal } from '@/components/icons'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'

import { Cover } from '../pets/media'

interface AdminMachine {
  id: string
  title: string
  kind: 'character' | 'transform'
  category: 'basic' | 'potion' | 'theme'
  color: string
  price: number
  enabled: boolean
  entries: { itemId: string; tier: 'common' | 'rare' | 'hidden'; name: string; portrait: string | null; portraitSmall: string | null }[]
}

const CATEGORY: Record<AdminMachine['category'], string> = { basic: '基础', potion: '药水', theme: '主题' }
const key = ['admin-machines'] as const

function useMachines() {
  return useQuery({ queryKey: key, queryFn: () => api<{ machines: AdminMachine[] }>('/api/admin/blind/machines') })
}

export function AdminMachines() {
  const list = useMachines()
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: (input: Record<string, unknown>) => api<unknown>('/api/admin/blind/machines', { method: 'POST', body: input }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
  const setEntry = useMutation({
    mutationFn: (input: { machineId: string; itemId: string; tier: string }) => api<unknown>(`/api/admin/blind/machines/${input.machineId}/entry`, { method: 'POST', body: { itemId: input.itemId, tier: input.tier } }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
  const removeEntry = useMutation({
    mutationFn: (input: { machineId: string; itemId: string }) => api<unknown>(`/api/admin/blind/machines/${input.machineId}/entry/${input.itemId}`, { method: 'DELETE' }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
  const [drafts, setDrafts] = useState<Record<string, { title?: string; color?: string }>>({})
  const [adding, setAdding] = useState<Record<string, string>>({})
  const [newTitle, setNewTitle] = useState('')
  const [newKind, setNewKind] = useState<'character' | 'transform'>('character')
  const [newCategory, setNewCategory] = useState<AdminMachine['category']>('theme')
  const [newColor, setNewColor] = useState('#d98e54')
  const [newPrice, setNewPrice] = useState('10')

  const draftOf = (machine: AdminMachine) => ({ title: drafts[machine.id]?.title ?? machine.title, color: drafts[machine.id]?.color ?? machine.color })
  const edit = (id: string, patch: { title?: string; color?: string }): void => setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }))

  const create = (): void =>
    save.mutate(
      { title: newTitle, kind: newKind, category: newCategory, color: newColor, price: Number(newPrice) },
      { onSuccess: () => { setNewTitle(''); toast.success('建好了') }, onError: (failure) => toast.error((failure as Error).message) },
    )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
        <Input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} placeholder="新机器名" className="w-40" />
        <select className="h-9 rounded-md border border-input bg-card dark:bg-muted pl-2.5 text-sm" value={newKind} onChange={(event) => { const next = event.target.value as 'character' | 'transform'; setNewKind(next); if (next === 'transform') setNewCategory('potion') }}>
          <option value="character">角色</option>
          <option value="transform">药水</option>
        </select>
        <select className="h-9 rounded-md border border-input bg-card dark:bg-muted pl-2.5 text-sm" value={newCategory} onChange={(event) => setNewCategory(event.target.value as AdminMachine['category'])}>
          <option value="theme">主题</option>
          <option value="basic">基础</option>
          <option value="potion">药水</option>
        </select>
        <input type="color" aria-label="主题色" value={newColor} onChange={(event) => setNewColor(event.target.value)} className="h-9 w-12 rounded border border-input bg-card p-1" />
        <Input value={newPrice} onChange={(event) => setNewPrice(event.target.value)} inputMode="numeric" className="w-20" aria-label="单次点数" />
        <Button size="sm" disabled={newTitle.trim() === ''} onClick={create}>新建机器</Button>
      </div>
      {(list.data?.machines ?? []).map((machine) => (
        <div key={machine.id} className="space-y-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 w-40"
              value={draftOf(machine).title}
              onChange={(event) => edit(machine.id, { title: event.target.value })}
              aria-label={`${machine.title} 标题`}
            />
            <input
              type="color"
              aria-label={`${machine.title} 主题色`}
              value={draftOf(machine).color}
              onChange={(event) => edit(machine.id, { color: event.target.value })}
              className="h-8 w-12 rounded border border-input bg-card p-1"
            />
            <span className="text-xs text-muted-foreground">{CATEGORY[machine.category]} · {machine.kind === 'character' ? '角色' : '药水'} · {machine.entries.length} 款</span>
            <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
              <span className="text-xs text-muted-foreground tabular-nums">{machine.price} 点数/次</span>
              <Button
                size="sm"
                onClick={() => save.mutate(
                  { id: machine.id, title: draftOf(machine).title, category: machine.category, color: draftOf(machine).color, kind: machine.kind, price: machine.price, enabled: machine.enabled },
                  { onSuccess: () => toast.success('已改') },
                )}
              >保存</Button>
              <Button
                size="sm"
                variant="outline"
                className="border-destructive/40 text-destructive hover:text-destructive"
                onClick={() => save.mutate({ id: machine.id, title: machine.title, category: machine.category, color: machine.color, kind: machine.kind, price: machine.price, enabled: !machine.enabled }, { onSuccess: () => toast.success(machine.enabled ? '已停用' : '已启用') })}
              >{machine.enabled ? '停用' : '启用'}</Button>
            </div>
          </div>
          <div className="divide-y rounded-md border">
            {machine.entries.map((entry) => (
              <div key={entry.itemId} className="flex items-center gap-2.5 px-2 py-1.5">
                <Cover clip={undefined} portrait={entry.portraitSmall ?? entry.portrait} alt={entry.name} className="w-9 shrink-0 rounded" noToggle />
                <span className="min-w-0 flex-1 truncate text-xs">{entry.name}</span>
                <select
                  className="h-7 w-16 rounded border border-input bg-card dark:bg-muted pr-6 pl-1.5 text-xs"
                  value={entry.tier}
                  aria-label={`${entry.name} 档位`}
                  onChange={(event) => setEntry.mutate({ machineId: machine.id, itemId: entry.itemId, tier: event.target.value })}
                >
                  <option value="common">普通</option><option value="rare">稀有</option><option value="hidden">隐藏</option>
                </select>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-7" aria-label={`${entry.name} 操作`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => removeEntry.mutate({ machineId: machine.id, itemId: entry.itemId }, { onSuccess: () => toast.success('已移出') })}>
                      从机器里删掉
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ))}
          </div>
          <div className="flex gap-1.5">
            <Input className="h-8 w-40" placeholder={machine.kind === 'transform' ? '药水 id，如 nod' : '作品 id，如 fox'} value={adding[machine.id] ?? ''} onChange={(event) => setAdding((current) => ({ ...current, [machine.id]: event.target.value }))} />
            <Button size="sm" variant="outline" onClick={() => setEntry.mutate({ machineId: machine.id, itemId: (adding[machine.id] ?? '').trim(), tier: 'common' }, { onSuccess: () => toast.success('加好了') })}>加一款</Button>
          </div>
        </div>
      ))}
    </div>
  )
}
