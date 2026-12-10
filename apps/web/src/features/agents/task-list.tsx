import { Link } from 'react-router'

import { ListTodoRow } from '@/components/icons'
import { cn } from '@/lib/utils'

import type { WireChat } from './data'

const STATUS: Record<string, string> = {
  queued: '排队',
  running: '在跑',
  waiting_user: '等你',
  interrupted: '中断',
  done: '完成',
  failed: '失败',
  cancelled: '停了',
}
const FIRST = ['running', 'waiting_user', 'queued']

/** Tasks still going or waiting for an answer come before the finished ones; the server's order holds inside each half. */
export function orderTasks(tasks: readonly WireChat[]): WireChat[] {
  return tasks.slice().sort((a, b) => Number(FIRST.includes(b.status)) - Number(FIRST.includes(a.status)))
}

/** The one word a task row says about itself, and how loud it says it. */
export function taskStatus(task: WireChat): { word: string; tone: 'muted' | 'failed' | 'waiting' | 'running' } {
  if (task.status === 'failed' && task.errorCategory === 'step_limit') return { word: '步数用完', tone: 'muted' }
  const tone = task.status === 'failed' ? 'failed' : task.status === 'waiting_user' ? 'waiting' : task.status === 'running' ? 'running' : 'muted'
  return { word: STATUS[task.status] ?? '', tone }
}

export const TASK_TONE = { failed: 'text-destructive', waiting: 'text-warn', running: 'text-seal' } as const

/** Task rows for a page list; the left rail draws its own narrower row from the same words. */
export function TaskList({ tasks }: { tasks: readonly WireChat[] }) {
  return (
    <>
      {tasks.map((task) => {
        const { word, tone } = taskStatus(task)
        return (
          <Link key={task.id} to={`/t/${task.id}`} data-task-row={task.id} className="flex min-h-12 items-center gap-3 px-3 py-2 text-sm hover:bg-muted">
            {task.status === 'running' ? (
              <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
                <span className="size-1.5 animate-breathe rounded-full bg-seal" />
              </span>
            ) : (
              <ListTodoRow className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className={cn('min-w-0 flex-1 truncate', task.unread && 'font-medium')}>{task.title || '一件事'}</span>
            <span className={cn('shrink-0 text-xs', tone === 'muted' ? 'text-muted-foreground' : TASK_TONE[tone])}>{word}</span>
            {task.unread && <span className="size-1.5 shrink-0 rounded-full bg-unread" aria-label="未读" />}
          </Link>
        )
      })}
    </>
  )
}
