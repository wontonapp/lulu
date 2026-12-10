import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

import { taskTitle, type Task } from '@/lib/types'

const WORKING = new Set<string>(['queued', 'running'])

function short(task: Task): string {
  const title = taskTitle(task)
  return title.length > 28 ? `${title.slice(0, 28)}…` : title
}

/**
 * Tasks keep running while the user looks at another one; say when one of
 * them finishes or needs an answer. Driven by the task-list poll, so the first
 * load (and the open task, which shows it inline) never toasts.
 */
export function useBackgroundTaskToasts(tasks: Task[] | undefined, activeId: string | null, open: (id: string) => void): void {
  const previous = useRef<Map<string, string> | null>(null)
  useEffect(() => {
    if (!tasks) return
    const before = previous.current
    previous.current = new Map(tasks.map((task) => [task.id, task.status]))
    if (!before) return
    for (const task of tasks) {
      const was = before.get(task.id)
      if (!was || was === task.status || task.id === activeId || !WORKING.has(was)) continue
      const action = { label: '查看', onClick: () => open(task.id) }
      const error = typeof task.error === 'object' && task.error !== null ? task.error : null
      if (task.status === 'done') toast.success('做好了', { description: short(task), action })
      else if (task.status === 'failed' && error?.category === 'step_limit') toast('步数用完，先停下了', { description: short(task), action })
      else if (task.status === 'failed') toast.error('没做成', { description: short(task), action })
      else if (task.status === 'waiting_user') toast('噜噜在等你回答', { description: short(task), action })
    }
  }, [tasks, activeId, open])
}
