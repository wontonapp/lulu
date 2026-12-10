import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ListTodoRow, PinRow } from '@/components/icons'
import { useHold } from '@/hooks/use-hold'
import { cn } from '@/lib/utils'

import type { WireChat } from './data'
import { sideChatName, type SideChat } from './model'
import { SideMenu } from './side-menu'

const STATUS: Record<string, string> = {
  queued: '排队',
  running: '在跑',
  waiting_user: '等你',
  interrupted: '中断',
  done: '完成',
  failed: '失败',
  cancelled: '停了',
}
const LIVE = ['running', 'waiting_user', 'queued']

/**
 * One row of the task list. To the reader a chat they opened (`side`) and a
 * card the lulu sent out (`task`) are the same thing; the kind only picks the
 * page it opens on, and that page keeps what it could do: a side chat can
 * send a reply to the main chat, a card can be stopped.
 */
export interface TaskItem {
  id: string
  kind: 'side' | 'task'
  /** As stored; empty when never named. */
  title: string
  name: string
  status: string
  errorCategory?: string | null
  unread: boolean
  at: string
  pinned: boolean
}

/** Side chats and sent-out cards as one list, in the order `orderTasks` gives. */
export function mergeTasks(sides: readonly SideChat[], cards: readonly WireChat[]): TaskItem[] {
  return orderTasks([
    ...sides.map((chat): TaskItem => ({
      id: chat.id,
      kind: 'side',
      title: chat.title,
      name: sideChatName(chat, sides),
      status: chat.status,
      unread: chat.unread,
      at: chat.at ?? '',
      pinned: chat.pinned,
    })),
    ...cards.map((card): TaskItem => ({
      id: card.id,
      kind: 'task',
      title: card.title ?? '',
      name: card.title || '一件事',
      status: card.status,
      errorCategory: card.errorCategory ?? null,
      unread: card.unread,
      at: card.updatedAt,
      pinned: card.pinned === true,
    })),
  ])
}

/** Pinned first, then whatever is still going or waiting for an answer, then the rest newest first. */
export function orderTasks(items: readonly TaskItem[]): TaskItem[] {
  return items
    .slice()
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(LIVE.includes(b.status)) - Number(LIVE.includes(a.status)) || b.at.localeCompare(a.at))
}

export const taskHref = (item: Pick<TaskItem, 'id' | 'kind'>): string => (item.kind === 'side' ? `/side/${item.id}` : `/t/${item.id}`)

/**
 * The one word a row says about itself, and how loud it says it. A chat the
 * reader opened is idle once a turn ends, so only live work gets a word there.
 */
export function taskStatus(item: Pick<TaskItem, 'kind' | 'status' | 'errorCategory'>): { word: string; tone: 'muted' | 'failed' | 'waiting' | 'running' } {
  if (item.kind === 'side' && !LIVE.includes(item.status)) return { word: '', tone: 'muted' }
  if (item.status === 'failed' && item.errorCategory === 'step_limit') return { word: '步数用完', tone: 'muted' }
  const tone = item.status === 'failed' ? 'failed' : item.status === 'waiting_user' ? 'waiting' : item.status === 'running' ? 'running' : 'muted'
  return { word: STATUS[item.status] ?? '', tone }
}

export const TASK_TONE = { failed: 'text-destructive', waiting: 'text-warn', running: 'text-seal' } as const

export const sideOf = (item: TaskItem): SideChat => ({ id: item.id, title: item.title, at: item.at, status: item.status, unread: item.unread, pinned: item.pinned })

/** The marker before a row's name: orange only while it is working. */
export function TaskMark({ item, className }: { item: TaskItem; className: string }) {
  if (item.status === 'running') {
    return (
      <span className={cn('grid shrink-0 place-items-center', className)} aria-hidden>
        <span className="size-1.5 animate-breathe rounded-full bg-seal" />
      </span>
    )
  }
  return <ListTodoRow className={cn('shrink-0', className)} />
}

/**
 * Task rows for a page list; the left rail draws its own narrower row from
 * the same words. With `menus`, a side chat carries its pin, rename, archive
 * and delete menu (cards have none, and keep the slot so the words line up).
 */
export function TaskList({
  items,
  menus = false,
  archived = false,
  onRename,
  editing,
}: {
  items: readonly TaskItem[]
  menus?: boolean
  archived?: boolean
  onRename?: (item: TaskItem) => void
  /** A row being renamed shows this instead. */
  editing?: { id: string; editor: ReactNode }
}) {
  return (
    <>
      {items.map((item) =>
        editing?.id === item.id ? (
          <div key={item.id}>{editing.editor}</div>
        ) : (
          <TaskLine key={item.id} item={item} menu={menus} archived={archived} {...(onRename && item.kind === 'side' ? { onRename: () => onRename(item) } : {})} />
        ),
      )}
    </>
  )
}

function TaskLine({ item, menu, archived, onRename }: { item: TaskItem; menu: boolean; archived: boolean; onRename?: () => void }) {
  const [open, setOpen] = useState(false)
  const withMenu = menu && item.kind === 'side'
  const hold = useHold(withMenu ? () => setOpen(true) : undefined)
  const { word, tone } = taskStatus(item)
  return (
    <div className="group flex min-h-12 items-center text-sm hover:bg-muted">
      <Link
        to={taskHref(item)}
        data-task-row={item.id}
        className={cn('flex min-w-0 flex-1 items-center gap-3 self-stretch py-2 pl-3 select-none [-webkit-touch-callout:none]', menu ? 'pr-1' : 'pr-3')}
        {...hold}
      >
        <TaskMark item={item} className="size-4 text-muted-foreground" />
        {item.pinned && !archived && <PinRow aria-label="已置顶" className="-mr-1.5 size-3.5 shrink-0 text-muted-foreground" />}
        <span className={cn('min-w-0 flex-1 truncate', item.unread && 'font-medium')}>{item.name}</span>
        {word && <span className={cn('shrink-0 text-xs', tone === 'muted' ? 'text-muted-foreground' : TASK_TONE[tone])}>{word}</span>}
        {item.unread && <span className="size-1.5 shrink-0 rounded-full bg-unread" aria-label="未读" />}
      </Link>
      {menu && (
        <span className="grid w-10 shrink-0 place-items-center">
          {withMenu && (
            <SideMenu
              chat={sideOf(item)}
              name={item.name}
              archived={archived}
              open={open}
              onOpenChange={setOpen}
              {...(onRename ? { onRename } : {})}
              className="md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:data-[state=open]:opacity-100"
            />
          )}
        </span>
      )}
    </div>
  )
}
