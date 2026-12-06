import { ArrowLeft, Brain, Trash } from '@/components/icons'
import { Link } from 'react-router'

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
import { Button } from '@/components/ui/button'
import { formatRelative } from '@/lib/format'
import { useState } from 'react'

import { AgentAvatar } from './avatar'

export interface MemoryItem {
  id: string
  text: string
  createdAt?: string | null
}

export interface MemoryGroup {
  key: string
  title: string
  aboutMe?: boolean
  portrait?: string | null
  items: MemoryItem[]
}

export function MemoryPage({
  groups,
  onDelete,
  onClear,
}: {
  groups: MemoryGroup[]
  onDelete: (groupKey: string, id: string) => Promise<void>
  onClear: (groupKey: string) => Promise<void>
}) {
  const [confirm, setConfirm] = useState<MemoryGroup | null>(null)

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <Link to="/" className="grid size-8 place-items-center rounded text-muted-foreground hover:bg-muted" aria-label="返回">
          <ArrowLeft className="size-4" />
        </Link>
        <Brain className="size-4 text-muted-foreground" />
        <h1 className="text-sm font-medium">记忆</h1>
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-4">
        {groups.map((group) => (
          <section key={group.key} className="mb-6">
            <div className="mb-1.5 flex items-center gap-2 px-1">
              {group.aboutMe ? (
                <span className="grid size-6 place-items-center rounded-full bg-muted text-muted-foreground">
                  <Brain className="size-3.5" />
                </span>
              ) : (
                <AgentAvatar src={group.portrait} name={group.title} className="size-6" />
              )}
              <h2 className="flex-1 text-xs font-medium text-muted-foreground">{group.title}</h2>
              {group.items.length > 0 && (
                <Button variant="ghost" size="sm" className="h-7 text-[11px] text-muted-foreground" onClick={() => setConfirm(group)}>
                  清空
                </Button>
              )}
            </div>
            {group.items.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">还没有</p>
            ) : (
              <ul className="space-y-1">
                {group.items.map((item) => (
                  <li key={item.id} className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60">
                    <span className="min-w-0 flex-1 text-sm leading-relaxed">{item.text}</span>
                    <span className="shrink-0 pt-0.5 text-[10px] text-muted-foreground">{formatRelative(item.createdAt)}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded p-0.5 text-muted-foreground opacity-60 hover:bg-background hover:text-destructive group-hover:opacity-100"
                      aria-label="删掉这条"
                      onClick={() => void onDelete(group.key, item.id)}
                    >
                      <Trash className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空「{confirm?.title}」的记忆？</AlertDialogTitle>
            <AlertDialogDescription>一起清掉 {confirm?.items.length} 条，清完不能恢复。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirm) return
                const group = confirm
                setConfirm(null)
                void onClear(group.key)
              }}
            >
              清空
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
